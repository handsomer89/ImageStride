"""Isolated local inference. Reuse weights only, never requests or user workflows."""
from __future__ import annotations

import gc
import json
import os
from pathlib import Path
import sys
import threading
import time

wire = sys.stdout.buffer
sys.stdout = sys.stderr
started = time.perf_counter()
MIB = 1024 ** 2
GIB = 1024 ** 3
TURBO_SIGMAS = [1.0, 0.978453, 0.95418, 0.926626, 0.89508, 0.845148, 0.704534, 0.414568, 0.0]


def event(stage, **attrs):
    attrs.update(stage=stage, elapsed=round((time.perf_counter() - started) * 1000))
    wire.write(json.dumps(attrs, ensure_ascii=True).encode("ascii") + b"\n")
    wire.flush()


def no_network(name, args):
    if name in {"socket.connect", "socket.bind", "socket.sendto"}:
        raise PermissionError("ImageStride works offline")


def check_size(size):
    width, height = size
    if not all(type(n) is int and 128 <= n <= 2048 and n % 32 == 0 for n in size):
        raise ValueError("frame bounds")
    if width * height > 2400000:
        raise ValueError("pixel limit")


def frame(size):
    check_size(size)
    width, height = size
    raw = sys.stdin.buffer.read(width * height * 4)
    if len(raw) != width * height * 4:
        raise ValueError("incomplete frame")
    return bytearray(raw)


def watch_owner():
    # A Windows venv launcher can die before the real Python process. Watch
    # the pipe without ever consuming bytes intended for the next request.
    if sys.platform == 'win32':
        import msvcrt
        import ctypes
        pipe = ctypes.c_void_p(msvcrt.get_osfhandle(sys.stdin.fileno()))
        peek = ctypes.WinDLL("kernel32", use_last_error=True).PeekNamedPipe
        available = ctypes.c_uint32()
        while peek(pipe, None, 0, None, ctypes.byref(available), None):
            time.sleep(0.2)
    else:
        import select
        poll = select.poll()
        poll.register(sys.stdin.fileno(), select.POLLHUP | select.POLLERR)
        poll.poll()
    os._exit(3)


class UnsupportedDevice(Exception):
    def __init__(self, code="device"):
        self.code = code
        super().__init__(code)


class MissingConvRot(UnsupportedDevice):
    def __init__(self, int4):
        super().__init__("int4" if int4 else "int8")


def error_code(exc):
    if isinstance(exc, UnsupportedDevice):
        return exc.code
    if isinstance(exc, ImportError):
        return "dependencies"
    why = str(exc).lower()
    if isinstance(exc, MemoryError) or any(k in why for k in (
        "out of memory", "1455", "allocat", "bad_alloc", "not enough memory"
    )):
        return "memory"
    if isinstance(exc, NotImplementedError) or any(k in why for k in (
        "not implemented", "unsupported dtype", "not supported", "no capable backend",
        "no kernel image", "invalid device function", "could not run 'aten::"
    )):
        return "operator"
    return "engine"


class ComputeDevice:
    """Only the selected PyTorch backend may manage this process's memory."""
    def __init__(self, torch, name, integrated=False):
        self.shared = integrated or name == "cpu"
        self.api = None
        if name == "cpu":
            self.kind, self.label = "cpu", "CPU"
            return
        if name == "mps":
            try:
                if sys.platform != "darwin" or not torch.backends.mps.is_available():
                    raise UnsupportedDevice("mps")
            except (AttributeError, OSError, RuntimeError, AssertionError) as exc:
                raise UnsupportedDevice("mps") from exc
            self.kind, self.label, self.shared = "mps", "Apple MPS", True
            # Unified memory has no independent CUDA-style VRAM/peak counters.
            # Shared devices are never pooled. The layer probe below must
            # actually run on MPS before the device can be selected.
            return
        if name not in ("nvidia", "amd", "intel"):
            raise UnsupportedDevice()
        # ROCm uses PyTorch's cuda namespace, including on Windows. Verify
        # the build as well as availability so CUDA cannot masquerade as HIP.
        self.kind = "xpu" if name == "intel" else "cuda"
        if self.kind == "cuda" and (name == "amd") != bool(getattr(torch.version, "hip", None)):
            raise UnsupportedDevice(name)
        self.api = getattr(torch, self.kind, None)
        try:
            if not self.api or not self.api.is_available():
                raise UnsupportedDevice(name)
            self.label = self.api.get_device_name()
            props = self.api.get_device_properties(self.api.current_device())
            self.shared |= any(getattr(props, field, False) is True for field in (
                "is_integrated_gpu", "is_integrated", "integrated"
            ))
        except (AttributeError, OSError, RuntimeError, AssertionError) as exc:
            raise UnsupportedDevice(name) from exc

    def memory(self):
        # Some XPU drivers cannot report global free VRAM. Do not infer it
        # from the allocator's local statistics or count shared RAM twice.
        if not self.shared:
            try:
                free, total = self.api.mem_get_info()
                if 0 <= free <= total:
                    return free, total
            except (AttributeError, TypeError, RuntimeError, OSError):
                pass
        return 0, 0

    def allocated(self):
        return self.api.memory_allocated() if self.api else 0

    def reset_peak(self):
        if self.api:
            self.api.reset_peak_memory_stats()

    def peak_mib(self):
        return round(self.api.max_memory_allocated() / MIB) if self.api else 0


def check_quantization(torch, mm, device, int4, probe=False):
    # A registered layout alone does not prove that its kernels run here.
    # Exercise one small pre-quantized ConvRot layer before opening any model.
    # Comfy's disabled formats use per-layer dequantization (e.g. CPU / XPU)
    # rather than requiring native integer matrix instructions.
    fmt = "convrot_w4a4" if int4 else "int8_tensorwise"
    try:
        import comfy.quant_ops as quant_ops
        layout = quant_ops.QUANT_ALGOS[fmt]["comfy_tensor_layout"]
        if not quant_ops.get_layout_class(layout):
            raise MissingConvRot(int4)
        if not probe:
            return
        import comfy.ops as ops
        dtype = mm.unet_dtype(device=device, supported_dtypes=[torch.bfloat16, torch.float32])
        layers = ops.mixed_precision_ops(compute_dtype=dtype, disabled=ops.get_disabled_quant_formats(device))
        config = json.dumps({"format": fmt, "convrot": True, "convrot_groupsize": 256}).encode()
        with torch.inference_mode():
            linear = layers.Linear(256, 256, bias=False, device=device)
            linear.load_state_dict({
                "weight": torch.ones((256, 128 if int4 else 256), dtype=torch.int8, device="cpu"),
                "weight_scale": torch.ones((256,) if int4 else (256, 1), dtype=torch.float32, device="cpu"),
                "comfy_quant": torch.tensor(list(config), dtype=torch.uint8, device="cpu"),
            })
            result = linear(torch.ones((32, 256), device=device, dtype=dtype))
            if not torch.isfinite(result).all():
                raise MissingConvRot(int4)
    except (ImportError, KeyError, AttributeError, RuntimeError, ValueError, TypeError, AssertionError) as exc:
        if error_code(exc) == "memory":
            raise
        raise MissingConvRot(int4) from exc


def identity(header):
    cache = header.get("cache") or {}
    return (header["variant"], header["compact"], cache.get("mode", "off"),
            cache.get("reserveMiB", 1280), tuple(sorted(header["weights"].items())),
            header["device"], header.get("integrated", False))


class Runtime:
    def __init__(self, root, header, reserve=1280):
        sys.path.insert(0, str(root))
        import torch
        self.device = ComputeDevice(torch, header["device"], header.get("integrated") is True)
        self.compact = self.device.shared or header.get("compact", False)
        sys.argv = ["imagestride", "--base-directory", os.getcwd(), "--disable-all-custom-nodes",
                    "--offline", "--cache-none", "--disable-dynamic-vram", "--disable-auto-launch",
                    "--disable-pinned-memory", "--disable-metadata"]
        if self.device.kind == "cpu":
            sys.argv.append("--cpu")
        else:
            sys.argv.extend(["--reserve-vram", str(reserve / 1024)])
            if self.compact:
                sys.argv.append("--lowvram")
        import comfy.options
        comfy.options.enable_args_parsing()
        # Leave CPU time for the editor and the rest of the desktop while
        # loading or running the encoder on a small card.
        torch.set_num_threads(min(6, max(1, (os.cpu_count() or 2) // 2)))
        import comfy.model_management as mm
        actual = mm.get_torch_device()
        if actual.type != self.device.kind:
            raise UnsupportedDevice()
        import comfy.sd as sd
        import comfy.utils as utils
        import comfy.sample as sample
        from comfy_extras.nodes_qwen import TextEncodeQwenImage21, QwenImage21Cache
        self.mm, self.torch, self.sd = mm, torch, sd
        self.utils, self.sample = utils, sample
        self.encoder, self.cache_node = TextEncodeQwenImage21, QwenImage21Cache

    def capabilities(self):
        supported = {}
        for key in ("int8", "int4"):
            try:
                check_quantization(self.torch, self.mm, self.mm.get_torch_device(), key == "int4", probe=True)
                supported[key] = True
            except MissingConvRot:
                supported[key] = False
                if os.environ.get("IMAGESTRIDE_WORKER_DEBUG") == "1":
                    import traceback
                    traceback.print_exc()
        code = None
        if not all(supported.values()):
            code = ("int4" if supported["int8"] else "int8") if any(supported.values()) else "operator"
        event("capabilities", device=self.device.label, code=code,
              integrated=self.device.shared and self.device.kind != "cpu", **supported)


class Engine(Runtime):
    def __init__(self, root, header):
        self.identity = identity(header)
        self.paths = header["weights"]
        self.mode = self.identity[2]
        if header["variant"] not in ("turbo", "turbo4", "standard"):
            raise ValueError("variant")
        reserve = self.identity[3]
        if self.mode not in ("off", "cpu", "gpu") or not 1280 <= reserve <= 8192:
            raise ValueError("cache policy")
        if set(self.paths) != {"diffusion", "textEncoder", "vae"} or any(
            Path(p).suffix != ".safetensors" or not Path(p).is_file() for p in self.paths.values()
        ):
            raise ValueError("weights")
        self.sizes = {k: Path(p).stat().st_size for k, p in self.paths.items()}
        self.vae = self.clip = self.model = None
        self.gpu_floor = max(2560, reserve) * MIB

        super().__init__(root, header, reserve)
        check_quantization(self.torch, self.mm, self.mm.get_torch_device(), header["variant"] == "turbo4")
        import psutil
        self.ram = psutil.virtual_memory
        total = self.ram().total
        self.ram_floor = max(5 * GIB, total // 5)
        if self.device.shared:
            # CPU and integrated graphics draw from one pool. Stage the
            # components, leaving room for an FP32 VAE and the desktop.
            self.mode = "off"
            largest = max(self.sizes["diffusion"], self.sizes["textEncoder"])
            if self.ram().available < largest + 2 * self.sizes["vae"] + 2 * GIB:
                raise UnsupportedDevice("ram")

        if self.mode != "off":
            free_gpu, total_gpu = self.device.memory()
            if not total_gpu or total < 22 * GIB or not self.fits():
                self.mode = "off"
            elif self.compact or total < 28 * GIB or total_gpu < 15 * GIB or free_gpu < self.gpu_floor:
                self.mode = "cpu"

    def fits(self, extra=0):
        return self.ram().available >= self.ram_floor + extra

    def offload(self):
        self.mm.unload_all_models()
        gc.collect()
        self.mm.soft_empty_cache()

    def drop(self, component):
        # LoadedModel holds weak references to the static Comfy patcher.
        # Detaching a live patcher would first copy its device tensors into
        # RAM. Drop our owner and collect cycles *before* asking for offload.
        if getattr(self, component) is not None:
            setattr(self, component, None)
            gc.collect()
            self.mm.soft_empty_cache()

    def trim(self, parts, required):
        for part in parts:
            if self.fits(required()):
                return True
            self.drop(part)
        return self.fits(required())

    def spill(self, key, patcher):
        # Estimate the tensors Comfy may move to the host to load the next
        # stage. Existing device weights do not need another transfer.
        loaded = patcher.loaded_size() if hasattr(patcher, "loaded_size") else 0
        needed = max(0, self.sizes[key] - loaded)
        free = self.device.memory()[0]
        deficit = needed * 1.1 + self.gpu_floor + 0.8 * GIB - free
        return min(self.device.allocated(), max(0, deficit))

    def retained(self):
        return {"encoder": self.clip is not None, "diffusion": self.model is not None,
                "vae": self.vae is not None}

    def pressure(self, completed=False):
        # At a job boundary all three components are expendable. Preserve
        # Python and device initialization alone if releasing weights restores RAM.
        parts = ("clip", "model", "vae")
        if self.mode == "off" or not self.trim(parts, lambda: 0):
            return "off"
        low_vram = self.mode == "gpu" and self.device.memory()[0] < self.gpu_floor
        if low_vram or (completed and self.mode == "cpu"):
            if not self.trim(parts, self.device.allocated):
                return "off"
            self.mode = "cpu"
            self.offload()
            if not self.trim(parts, lambda: 0):
                return "off"
        if not any(self.retained().values()):
            self.mode = "cpu"
        return self.mode

    def encoder_options(self):
        # ComfyUI's --lowvram defaults to CPU text encoding. With staged
        # offload, the encoder never needs to share the card with the sampler.
        # Use a GPU for this stage only if the actual free device budget can
        # cover its weights, intermediate tensors and the desktop reserve.
        if not self.compact or self.mode != "cpu":
            return {}
        free, total = self.device.memory()
        required = self.sizes["textEncoder"] * 1.15 + self.gpu_floor + GIB // 2
        if total < 11.5 * GIB or free < required:
            return {}
        return {"load_device": self.mm.get_torch_device()}

    def prepare(self, reused):
        sd = self.sd
        event("autoencoder", device=self.device.label)
        reused["vae"] = self.vae is not None
        if self.vae is None:
            data, metadata = self.utils.load_torch_file(self.paths["vae"], safe_load=True, return_metadata=True)
            self.vae = sd.VAE(sd=data, metadata=metadata)
            self.vae.throw_exception_if_invalid()
            del data
        event("encoder")
        if self.model is not None:
            # The previous diffusion weights may still occupy most of the
            # device. Discard them before encoding if a swap would exceed RAM.
            if self.mode == "gpu":
                reserve = self.spill("textEncoder", getattr(self.clip, "patcher", None))
            else:
                reserve = self.sizes["textEncoder"] if self.clip is None else 0
            if not self.fits(reserve):
                self.drop("model")
        options = self.encoder_options()
        # Re-evaluate staged residency when another app takes GPU memory,
        # without keeping both a CPU and a GPU instance.
        if self.compact and self.clip is not None and self.clip_options != options:
            self.drop("clip")
        reused["encoder"] = self.clip is not None
        if self.clip is None:
            self.clip_options = options
            self.clip = sd.load_clip(ckpt_paths=[self.paths["textEncoder"]], embedding_directory=[],
                                     clip_type=sd.CLIPType.QWEN_IMAGE, model_options=options)
            self.tokenizer_class = type(self.clip.tokenizer)
        else:
            # Build a clean tokenizer from static local metadata. In particular,
            # do not keep a tokenizer's word cache between unrelated prompts.
            self.clip.tokenizer = self.tokenizer_class(
                embedding_directory=[], tokenizer_data=getattr(self.clip, "tokenizer_metadata", {}).copy()
            )

    def condition(self, header, raw_frames):
        torch = self.torch
        refs = {}
        for i, ((width, height), raw) in enumerate(zip(header["images"], raw_frames)):
            pixels = torch.frombuffer(raw, dtype=torch.uint8).view(1, height, width, 4)
            refs[f"image_{i + 1}"] = pixels.to(torch.float32).div_(255)
        if self.device.api and self.compact and not self.clip_options:
            event("conditioning", device="CPU 分段编码")
        else:
            event("conditioning", device=self.device.label)
        # Direct text-to-image jobs may omit a negative prompt. Do not
        # carry conditioning over from an earlier request in the same worker.
        result = self.encoder.execute(self.clip, header["prompt"], header.get("negative", ""),
                                      vae=self.vae, resolution=0, images=refs)
        self.clip.tokenizer = None
        latent = result[2]["samples"]
        width, height = header["width"], header["height"]
        if not raw_frames:
            latent = torch.zeros([1, 64, height // 16, width // 16], device=self.mm.intermediate_device())
        elif header["images"][0] != [width, height]:
            raise ValueError("latent does not match source")
        return result[0], result[1], latent

    def transition(self, component):
        if self.mode == "gpu":
            # Do not turn a transient low at the end of encoding into a full
            # restart. The next stage may use a previously retained model.
            if component == "clip":
                reserve = self.spill("diffusion", self.model)
            else:
                reserve = self.spill("vae", getattr(self.vae, "patcher", None))
            if not self.fits(reserve):
                self.drop("clip")
            if not self.fits():
                self.drop("model")
            if self.fits():
                self.mm.free_memory(self.gpu_floor, self.mm.get_torch_device())
            return
        if self.mode == "off":
            setattr(self, component, None)
        else:
            # Avoid holding the encoder in host memory alongside the next
            # cold diffusion load when only one of them fits.
            extra = self.sizes["diffusion"] if component == "clip" and self.model is None else 0
            if not self.fits(self.device.allocated() + extra):
                self.drop("clip")
            if not self.fits(self.device.allocated()):
                self.drop("model")
        self.offload()

    def diffuse(self, header, positive, negative, latent):
        event("diffusion", device=self.device.label)
        if self.model is None:
            model = self.sd.load_diffusion_model(self.paths["diffusion"])
            self.model = self.cache_node.execute(model, "cpu" if self.compact else "auto", "int8")[0]
        seed = header["seed"]
        noise = self.sample.prepare_noise(latent, seed)
        turbo = header["variant"] in ("turbo", "turbo4")
        steps = 8 if turbo else header["steps"]
        sigmas = self.torch.tensor(TURBO_SIGMAS, dtype=self.torch.float32) if turbo else None

        def progress(index, _denoised, _noisy, total):
            event("sampling", step=index + 1, steps=total)

        event("sampling", step=0, steps=steps)
        try:
            return self.sample.sample(self.model, noise, steps, header["cfg"], "euler", "simple",
                                      positive, negative, latent, sigmas=sigmas, seed=seed,
                                      callback=progress, disable_pbar=True)
        finally:
            # Comfy resets the prefix KV in model cleanup as well. Keep its
            # lifetime bounded to one sample even when the patcher stays alive.
            transformer = self.model.model.diffusion_model
            if hasattr(transformer, "reset_prefix_cache"):
                transformer.reset_prefix_cache(False)

    def generate(self, header, raw_frames, reused):
        torch = self.torch
        self.prepare(reused)
        conditioning = self.condition(header, raw_frames)
        raw_frames.clear()
        self.transition("clip")
        # Report a hit only at the point the object is actually used. The
        # encoder hand-off above may have evicted this component.
        reused["diffusion"] = self.model is not None
        samples = self.diffuse(header, *conditioning)
        del conditioning
        self.transition("model")
        event("decoding")
        decoded = self.vae.decode(samples)[0]
        if tuple(decoded.shape[:2]) != (header["height"], header["width"]) or decoded.shape[2] not in (3, 4):
            raise ValueError("invalid result shape")
        if not torch.isfinite(decoded).all():
            raise ValueError("invalid result values")
        pixels = decoded.float().clamp_(0, 1).mul_(255).round_().byte().cpu()
        if pixels.shape[2] == 3:
            pixels = torch.cat([pixels, torch.full_like(pixels[:, :, :1], 255)], dim=2)
        return pixels.contiguous().numpy().tobytes()


def next_request(root, engine):
    global started
    line = sys.stdin.buffer.readline(65536)
    if not line:
        return None
    started = time.perf_counter()
    header = json.loads(line.decode("utf-8"))
    del line
    if header.get("control") == "capabilities" and engine is None:
        threading.Thread(target=watch_owner, daemon=True).start()
        Runtime(root, header).capabilities()
        return None
    if header == {"control": "pressure"} and engine is not None:
        with engine.torch.inference_mode():
            mode = engine.pressure()
        event("cache", mode=mode)
        return engine if mode != "off" else None
    check_size((header["width"], header["height"]))
    images = header["images"]
    if len(images) > 3:
        raise ValueError("references")
    if len(images) == 3:
        width, height = images[2]
        if images[0] != images[1] or width * height > 300000:
            raise ValueError("reference dimensions")
    frames = [frame(size) for size in header["images"]]
    event("runtime")
    reused = {"process": engine is not None}
    if engine is None:
        threading.Thread(target=watch_owner, daemon=True).start()
        engine = Engine(root, header)
    elif engine.identity != identity(header):
        raise ValueError("worker identity")
    width, height = header["width"], header["height"]
    torch = engine.torch
    engine.device.reset_peak()
    with torch.inference_mode():
        payload = engine.generate(header, frames, reused)
        del frames, header
        if engine.mode == "gpu":
            gc.collect()
            engine.mm.soft_empty_cache()
        mode = engine.pressure(completed=True)
    event("result", width=width, height=height, bytes=len(payload), cache=mode,
          reused=reused, retained=engine.retained() if mode != "off" else {},
          peakMiB=engine.device.peak_mib())
    wire.write(payload)
    wire.flush()
    # All image tensors, input bytes, prompt and output leave scope here.
    return engine if mode != "off" else None


def run():
    sys.addaudithook(no_network)
    os.environ.update(
        HF_HUB_OFFLINE="1",
        TRANSFORMERS_OFFLINE="1",
        HF_HUB_DISABLE_TELEMETRY="1",
        DO_NOT_TRACK="1",
        TOKENIZERS_PARALLELISM="false",
    )
    if sys.platform == "win32":
        # Limit scheduling changes to our own child process. A venv launcher
        # may be a different process, so set priority in the interpreter.
        try:
            import psutil
            psutil.Process().nice(psutil.BELOW_NORMAL_PRIORITY_CLASS)
        except (ImportError, AttributeError, OSError):
            pass
        except psutil.Error:
            pass
    root = Path(sys.argv[1]).resolve(strict=True)
    if sys.flags.no_site:
        # Our Unix interpreter starts with -I -S. No startup hooks, .pth
        # scripts, user packages, externally supplied modules or PYTHONPATH.
        sys.path.append(str(root.parent / "python/lib/python3.12/site-packages"))
    engine = None
    while True:
        engine = next_request(root, engine)
        if engine is None:
            return 0


if __name__ == "__main__":
    try:
        exit_code = run()
    except Exception as exc:
        if os.environ.get("IMAGESTRIDE_WORKER_DEBUG") == "1":
            import traceback
            traceback.print_exc()
            sys.stderr.flush()
        # The parent closes this process as soon as it receives the error.
        event("error", code=error_code(exc), kind=type(exc).__name__)
        exit_code = 2
    wire.flush()
    sys.stderr.flush()
    os._exit(exit_code)
