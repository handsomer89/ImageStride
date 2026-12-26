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


def frame(size):
    width, height = size
    if not all(isinstance(n, int) and 128 <= n <= 2048 and n % 32 == 0 for n in size):
        raise ValueError("frame bounds")
    if width * height > 1700000:
        raise ValueError("pixel limit")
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
    pass


class MissingConvRot(Exception):
    pass


def identity(header):
    cache = header.get("cache") or {}
    return (header["variant"], header["compact"], cache.get("mode", "off"),
            cache.get("reserveMiB", 1280), tuple(sorted(header["weights"].items())))


class Engine:
    def __init__(self, root, header):
        self.identity = identity(header)
        self.paths = header["weights"]
        self.compact = header["compact"]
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

        sys.path.insert(0, str(root))
        sys.argv = ["imagestride", "--base-directory", os.getcwd(), "--disable-all-custom-nodes",
                    "--offline", "--cache-none", "--disable-dynamic-vram", "--disable-auto-launch",
                    "--disable-pinned-memory", "--disable-metadata", "--reserve-vram", str(reserve / 1024)]
        if self.compact:
            sys.argv.append("--lowvram")
        import comfy.options
        comfy.options.enable_args_parsing()
        import torch
        if not torch.cuda.is_available() or not torch.cuda.is_bf16_supported():
            raise UnsupportedDevice()
        # Leave CPU time for the editor and the rest of the desktop while
        # loading or running the encoder on a small card.
        torch.set_num_threads(min(6, max(1, (os.cpu_count() or 2) // 2)))
        import comfy.model_management as mm
        import comfy.sd as sd
        import comfy.utils as utils
        import comfy.sample as sample
        from comfy_extras.nodes_qwen import TextEncodeQwenImage21, QwenImage21Cache
        if header["variant"] == "turbo4":
            # Check the installed runtime rather than comparing version strings.
            # A build can ship the format metadata with no usable kitchen backend.
            try:
                import comfy.quant_ops as quant_ops
                layout = quant_ops.QUANT_ALGOS["convrot_w4a4"]["comfy_tensor_layout"]
                if not quant_ops.get_layout_class(layout):
                    raise MissingConvRot()
            except (ImportError, KeyError, AttributeError) as exc:
                raise MissingConvRot() from exc

        self.mm, self.torch, self.sd = mm, torch, sd
        self.utils, self.sample = utils, sample
        self.encoder, self.cache_node = TextEncodeQwenImage21, QwenImage21Cache
        if self.mode != "off":
            import psutil
            self.ram = psutil.virtual_memory
            total = self.ram().total
            self.ram_floor = max(5 * GIB, total // 5)
            free_gpu, total_gpu = torch.cuda.mem_get_info()
            if total < 22 * GIB or not self.fits():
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
        free = self.torch.cuda.mem_get_info()[0]
        deficit = needed * 1.1 + self.gpu_floor + 0.8 * GIB - free
        return min(self.torch.cuda.memory_allocated(), max(0, deficit))

    def retained(self):
        return {"encoder": self.clip is not None, "diffusion": self.model is not None,
                "vae": self.vae is not None}

    def pressure(self, completed=False):
        # At a job boundary all three components are expendable. Preserve
        # Python/CUDA initialization alone if releasing weights restores RAM.
        parts = ("clip", "model", "vae")
        if self.mode == "off" or not self.trim(parts, lambda: 0):
            return "off"
        low_vram = self.mode == "gpu" and self.torch.cuda.mem_get_info()[0] < self.gpu_floor
        if low_vram or (completed and self.mode == "cpu"):
            if not self.trim(parts, self.torch.cuda.memory_allocated):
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
        # Use CUDA for this stage only if the actual free device budget can
        # cover its weights, intermediate tensors and the desktop reserve.
        if not self.compact or self.mode != "cpu":
            return {}
        free, total = self.torch.cuda.mem_get_info()
        required = self.sizes["textEncoder"] * 1.15 + self.gpu_floor + GIB // 2
        if total < 11.5 * GIB or free < required:
            return {}
        return {"load_device": self.mm.get_torch_device()}

    def prepare(self, reused):
        sd = self.sd
        event("autoencoder", device=self.torch.cuda.get_device_name())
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
        if self.compact and not self.clip_options:
            event("conditioning", device="CPU 分段编码")
        else:
            event("conditioning", device=torch.cuda.get_device_name())
        result = self.encoder.execute(self.clip, header["prompt"], header["negative"],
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
            if not self.fits(self.torch.cuda.memory_allocated() + extra):
                self.drop("clip")
            if not self.fits(self.torch.cuda.memory_allocated()):
                self.drop("model")
        self.offload()

    def diffuse(self, header, positive, negative, latent):
        event("diffusion", device=self.torch.cuda.get_device_name())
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
    if header == {"control": "pressure"} and engine is not None:
        with engine.torch.inference_mode():
            mode = engine.pressure()
        event("cache", mode=mode)
        return engine if mode != "off" else None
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
    torch.cuda.reset_peak_memory_stats()
    with torch.inference_mode():
        payload = engine.generate(header, frames, reused)
        del frames, header
        if engine.mode == "gpu":
            gc.collect()
            engine.mm.soft_empty_cache()
        mode = engine.pressure(completed=True)
    event("result", width=width, height=height, bytes=len(payload), cache=mode,
          reused=reused, retained=engine.retained() if mode != "off" else {},
          peakMiB=round(torch.cuda.max_memory_allocated() / MIB))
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
    engine = None
    while True:
        engine = next_request(root, engine)
        if engine is None:
            return 0


if __name__ == "__main__":
    try:
        exit_code = run()
    except Exception as exc:
        why = str(exc).lower()
        code = "memory" if "out of memory" in why or "1455" in why or "allocat" in why else "engine"
        if isinstance(exc, (ImportError, ModuleNotFoundError)):
            code = "dependencies"
        elif isinstance(exc, UnsupportedDevice):
            code = "device"
        elif isinstance(exc, MissingConvRot):
            code = "int4"
        event("error", code=code, kind=type(exc).__name__)
        if os.environ.get("IMAGESTRIDE_WORKER_DEBUG") == "1":
            import traceback
            traceback.print_exc()
        exit_code = 2
    wire.flush()
    sys.stderr.flush()
    os._exit(exit_code)
