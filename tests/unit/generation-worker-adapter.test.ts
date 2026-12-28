import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { isAbsolute } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

// Optional Python standard-library test. No site packages, executable model
// files, real torch/Comfy imports or CUDA calls are permitted in this fixture.
const python = process.env.IMAGESTRIDE_TEST_PYTHON
const fixture = String.raw`
import contextlib, gc, io, json, pathlib, sys, weakref
from types import SimpleNamespace as Box
source = pathlib.Path(sys.argv[1])
ns = dict(__name__="fixture")
exec(compile(source.read_bytes(), source, "exec"), ns)
sys.stdout = sys.__stdout__
Engine = ns["Engine"]
GiB = 1 << 30
calls = []
released = []
ram = Box(total=32 * GiB, available=22 * GiB)
gpu = Box(total=16 * GiB, free=5 * GiB, allocated=4 * GiB)
active = Box(type="cuda")
cuda = Box(is_available=lambda: True, is_bf16_supported=lambda: True,
           current_device=lambda: 0, get_device_properties=lambda i: Box(integrated=False),
           get_device_name=lambda: "test", mem_get_info=lambda: (gpu.free, gpu.total),
           memory_allocated=lambda: gpu.allocated, max_memory_allocated=lambda: gpu.allocated,
           reset_peak_memory_stats=lambda: calls.append("reset-peak"))

class Tensor:
    shape = (128, 128, 4)
    def __getitem__(self, index):
        return self
    def __getattr__(self, name):
        return lambda *args, **kwargs: self
    def tobytes(self):
        return bytes(128 * 128 * 4)
    def all(self):
        return True

def load(name, value):
    calls.append(name)
    return value

class Tokenizer:
    def __init__(self, **kwargs):
        self.prompt = None
        released.append(weakref.ref(self))

def encode(clip, prompt, negative, vae, resolution, images):
    assert clip.tokenizer.prompt is None
    if prompt == "next":
        assert negative == ""
    clip.tokenizer.prompt = prompt
    for image in images.values():
        released.append(weakref.ref(image))
    return Tensor(), Tensor(), {"samples": Tensor()}

def reset_cache(enabled):
    assert enabled is False
    calls.append("clear-prefix")

mm = Box(unload_all_models=lambda: calls.append("unload"),
         get_torch_device=lambda: active, intermediate_device=lambda: "cpu",
         unet_dtype=lambda device, supported_dtypes: supported_dtypes[-1],
         free_memory=lambda reserve, dev: calls.append("trim"),
         soft_empty_cache=lambda: None)
model = Box(model=Box(diffusion_model=Box(reset_prefix_cache=reset_cache)))
sd = Box(CLIPType=Box(QWEN_IMAGE="qwen"),
         load_clip=lambda **kwargs: load("clip", Box(tokenizer=Tokenizer())),
         load_diffusion_model=lambda *args: load("model", model),
         VAE=lambda **kwargs: load("vae", Box(throw_exception_if_invalid=lambda: None,
                                              decode=lambda samples: Tensor())))
schedules = []
def sample_steps(_model, _noise, steps, cfg, *a, **kw):
    schedules.append((steps, cfg, kw["sigmas"]))
    return Tensor()

sample = Box(prepare_noise=lambda *a: Tensor(), sample=sample_steps)
utils = Box(load_torch_file=lambda *args, **kwargs: ({}, {}))
quant = Box(QUANT_ALGOS={"int8_tensorwise":{"comfy_tensor_layout":"int8"}},
            get_layout_class=lambda name: object if name in ("int8","int4") else None)
comfy = Box(options=Box(enable_args_parsing=lambda: None), sd=sd, quant_ops=quant,
            model_management=mm, sample=sample, utils=utils)
nodes = Box(TextEncodeQwenImage21=Box(execute=encode),
            QwenImage21Cache=Box(execute=lambda m, *args: [m]))
sys.modules.update({"torch": Box(cuda=cuda, version=Box(hip=None), set_num_threads=lambda n: None,
                       int8=2, bfloat16=3, ones=lambda shape, **kw: Box(shape=shape, **kw),
                       zeros=lambda *a, **kw: Tensor(), tensor=lambda values, **kw: list(values),
                       uint8=0, float32=1, frombuffer=lambda *a, **kw: Tensor(),
                       isfinite=lambda tensor: tensor, inference_mode=contextlib.nullcontext),
                    "psutil": Box(virtual_memory=lambda: ram),
                    "comfy": comfy, "comfy.options": comfy.options, "comfy.quant_ops": quant,
                    "comfy.sd": sd, "comfy.sample": sample, "comfy.utils": utils,
                    "comfy.model_management": mm, "comfy_extras": Box(nodes_qwen=nodes),
                    "comfy_extras.nodes_qwen": nodes})
ns["watch_owner"] = lambda: None
ns["wire"] = io.BytesIO()
events = []
ns["event"] = lambda stage, **attrs: events.append(dict(stage=stage, **attrs))
header = dict(device="nvidia", weights={k:k+".safetensors" for k in ("diffusion", "textEncoder", "vae")},
              variant="turbo", compact=False, cache={"mode":"gpu","reserveMiB":2560},
              prompt="first", negative="", seed=9, width=128, height=128,
              images=[[128, 128]], cfg=1, steps=8)

# No filesystem model reads. These are only metadata consumed by Engine.
class Weight:
    suffix = ".safetensors"
    def __init__(self, name):
        self.size = GiB if "vae" in name else 7 * GiB if "diffusion" in name else 9 * GiB
    def stat(self):
        return Box(st_size=self.size)
    def is_file(self):
        return True

ns["Path"] = Weight
def submit(engine, record):
    data = (json.dumps(record)+"\n").encode()
    if record.get("images"):
        data += bytes(128 * 128 * 4)
    sys.stdin = Box(buffer=io.BytesIO(data))
    value = ns["next_request"]("unused", engine)
    gc.collect()
    assert all(ref() is None for ref in released), "request retained by engine"
    return value

engine = submit(None, header)
none = dict(encoder=False, diffusion=False, vae=False)
all_weights = dict(encoder=True, diffusion=True, vae=True)
assert events[-1]["reused"] == dict(process=False, **none)
assert events[-1]["retained"] == all_weights
assert engine.mode == "gpu"
text_only = dict(header, prompt="next", seed=88, images=[])
del text_only["negative"]
assert submit(engine, text_only) is engine
assert events[-1]["reused"] == dict(process=True, **all_weights)
assert [calls.count(k) for k in ("clip","model","vae")] == [1,1,1]
assert calls.count("clear-prefix") == calls.count("reset-peak") == 2
assert "unload" not in calls
gpu.free = 2 * GiB
assert submit(engine, {"control":"pressure"}).mode == "cpu"
assert calls.count("unload") == 1
assert submit(engine, header) is engine
assert [calls.count(k) for k in ("clip","model","vae")] == [1,1,1]
assert calls.count("clear-prefix") == 3
assert calls.count("unload") >= 4
ram.available = 6 * GiB
assert submit(engine, {"control":"pressure"}) is None
ram.available = 22 * GiB
gpu.total = 12 * GiB
cpu = submit(None, header)
assert cpu.mode == "cpu"
assert submit(None, dict(header, cache={})) is None
assert events[-1]["retained"] == {}
assert submit(None, dict(header, compact=True, cache={"mode":"cpu"})).mode == "cpu"
staged_header = dict(header, compact=True, cache={"mode":"cpu"})
gpu.total, gpu.free = 16 * GiB, 14 * GiB
staged = submit(None, staged_header)
assert staged.clip_options == {"load_device": active}
assert submit(staged, staged_header) is staged and events[-1]["reused"]["encoder"]
gpu.free = 8 * GiB
assert submit(staged, staged_header) is staged
assert staged.clip_options == {} and not events[-1]["reused"]["encoder"]
gpu.total, gpu.free = 8 * GiB, 7 * GiB
assert submit(None, staged_header).clip_options == {}
gpu.total, gpu.free = 12 * GiB, 2 * GiB
try:
    submit(cpu, dict(header, variant="standard"))
except ValueError as err:
    assert "identity" in str(err)
else:
    raise AssertionError("should not mix model variants")

try:
    submit(None, dict(header, variant="turbo4"))
except ns["MissingConvRot"]:
    pass
else:
    raise AssertionError("missing INT4 support should fail before model loading")
quant.QUANT_ALGOS["convrot_w4a4"] = {"comfy_tensor_layout":"int4"}
assert submit(None, dict(header, variant="turbo4")).mode == "cpu"
assert schedules[-1] == schedules[0] == (8, 1, ns["TURBO_SIGMAS"])
submit(None, dict(header, variant="standard", steps=25, cfg=3))
assert schedules[-1] == (25, 3, None)

# Simulate the 32 GiB case: RAM dips to 4.8 GiB while the encoder is in use.
# Its release may be sufficient, or the old diffusion weights may have to go.
gpu.total, gpu.free = 16 * GiB, 14 * GiB
engine = submit(None, header)
def encoding_spike(*args, **kwargs):
    ram.available = 4.8 * GiB
    return encode(*args, **kwargs)

def recover_after_encoder():
    if engine.clip is None:
        ram.available = 12 * GiB

nodes.TextEncodeQwenImage21.execute = encoding_spike
mm.soft_empty_cache = recover_after_encoder
assert submit(engine, header) is engine
partial = dict(encoder=False, diffusion=True, vae=True)
assert events[-1]["reused"] == dict(process=True, **all_weights)
assert events[-1]["retained"] == partial
nodes.TextEncodeQwenImage21.execute = encode
assert submit(engine, header) is engine
assert events[-1]["reused"] == dict(process=True, **partial)

# A warm device with little system headroom may need to move an old
# diffusion model onto the host to make room for the text encoder.
gpu.free, ram.available = 4.5 * GiB, 8.2 * GiB
def recovered_before_encode(*args, **kwargs):
    assert engine.model is None
    ram.available = 15 * GiB
    return encode(*args, **kwargs)

nodes.TextEncodeQwenImage21.execute = recovered_before_encode
assert submit(engine, header) is engine
assert events[-1]["reused"] == dict(process=True, encoder=True, diffusion=False, vae=True)
gpu.free = 14 * GiB

def recover_after_both():
    if engine.clip is None and engine.model is None:
        ram.available = 10 * GiB

nodes.TextEncodeQwenImage21.execute = encoding_spike
mm.soft_empty_cache = recover_after_both
before = calls.count("model")
assert submit(engine, header) is engine
assert calls.count("model") == before + 1
assert events[-1]["reused"] == dict(process=True, encoder=True, diffusion=False, vae=True)
assert events[-1]["retained"] == partial

# A still higher peak can evict even the VAE. The interpreter is only
# allowed to stay alive if the original 20 percent floor has been restored.
nodes.TextEncodeQwenImage21.execute = encode
def recover_after_vae():
    ram.available = (4.8 if engine.vae is not None else 10) * GiB

mm.soft_empty_cache = recover_after_vae
assert submit(engine, header) is engine
assert events[-1]["retained"] == none
assert engine.mode == "cpu"
mm.soft_empty_cache = lambda: None
ram.available = 22 * GiB
assert submit(engine, header) is engine
assert events[-1]["reused"] == dict(process=True, **none)
ram.available = 6 * GiB
assert submit(engine, {"control":"pressure"}) is None

# Switching the compute device must never reuse a process, even when host
# caching and the checkpoint are unchanged.
try:
    submit(engine, dict(header, device="cpu"))
except ValueError as exc:
    assert "identity" in str(exc)
else:
    raise AssertionError("mixed compute devices")

torch = sys.modules["torch"]
def rejected(name, expected):
    previous = calls.count("vae")
    try:
        submit(None, dict(header, device=name))
    except ns["UnsupportedDevice"] as exc:
        assert ns["error_code"](exc) == expected
    else:
        raise AssertionError("device fallback must be explicit")
    assert calls.count("vae") == previous

ram.available = 22 * GiB
rejected("amd", "amd")
rejected("intel", "intel")
rejected("bad", "device")
torch.version.hip = "7.2"
rejected("nvidia", "nvidia")
amd = submit(None, dict(header, device="amd"))
assert amd.device.kind == "cuda" and amd.mode == "gpu"
assert events[-1]["peakMiB"] == 4096
assert "--cpu" not in sys.argv

# XPU and CPU paths must also work in an interpreter with no CUDA module.
del torch.cuda
torch.xpu = Box(**vars(cuda))
torch.xpu.get_device_name = lambda: "Intel Graphics"
torch.xpu.max_memory_allocated = lambda: 3 * GiB
rejected("intel","device")  # mm still points at cuda
active.type = "xpu"
xpu = submit(None, dict(header, device="intel"))
assert events[-1]["peakMiB"] == 3072
assert next(e for e in reversed(events) if e["stage"] == "diffusion")["device"] == "Intel Graphics"
assert xpu.mode == "gpu" and xpu.device.api is torch.xpu
del torch.xpu.mem_get_info
assert submit(None, dict(header, device="intel")) is None
torch.xpu.get_device_properties = lambda i: Box(is_integrated_gpu=True)
assert submit(None, dict(header, device="intel")) is None
assert "--lowvram" in sys.argv and "--cpu" not in sys.argv
ram.available = 6 * GiB
rejected("intel", "ram")
del torch.xpu
active.type = "cpu"
rejected("cpu", "ram")
ram.available = 22 * GiB
previous = calls.count("reset-peak")
assert submit(None, dict(header, device="cpu", compact=True)) is None
assert "--cpu" in sys.argv and "--lowvram" not in sys.argv and "--reserve-vram" not in sys.argv
assert events[-1]["peakMiB"] == 0
assert next(e for e in reversed(events) if e["stage"] == "diffusion")["device"] == "CPU"
assert previous == calls.count("reset-peak")

# Apple Silicon shares RAM and has no independent CUDA allocator. The
# selected backend must be available and match Comfy's actual device.
original_platform = sys.platform
sys.platform = "darwin"
torch.backends = Box(mps=Box(is_available=lambda: False))
rejected("mps", "mps")
torch.backends.mps.is_available = lambda: True
rejected("mps", "device")
active.type = "mps"
assert submit(None, dict(header, device="mps")) is None
assert "--cpu" not in sys.argv and events[-1]["peakMiB"] == 0
assert next(e for e in reversed(events) if e["stage"] == "diffusion")["device"] == "Apple MPS"
ram.available = 6 * GiB
rejected("mps", "ram")
ram.available = 22 * GiB
active.type, sys.platform = "cpu", original_platform

# Install-time inspection exercises two tiny layers without reading models,
# and an unavailable operator only disables its corresponding variant.
class Linear:
    def __init__(self, in_dim, out_dim, bias, device):
        assert in_dim == out_dim == 256 and not bias and device.type == "cpu"
    def load_state_dict(self, state):
        self.fmt = json.loads(bytes(state["comfy_quant"]))["format"]
        assert state["weight"].shape == (256, 128 if self.fmt == "convrot_w4a4" else 256)
    def __call__(self, x):
        assert x.shape == (32, 256) and x.device.type == "cpu"
        calls.append(self.fmt)
        if self.fmt == "convrot_w4a4":
            raise NotImplementedError("unsupported operator")
        return Tensor()

comfy.ops = Box(get_disabled_quant_formats=lambda device: {"int8_tensorwise","convrot_w4a4"},
                mixed_precision_ops=lambda **kwargs: Box(Linear=Linear))
sys.modules["comfy.ops"] = comfy.ops
previous = len(calls)
assert submit(None, dict(control="capabilities",device="cpu")) is None
assert calls[previous:] == ["int8_tensorwise", "convrot_w4a4"]
assert events[-1] == dict(stage="capabilities",device="CPU",integrated=False,
                          int8=True,int4=False,code="int4")
assert ns["error_code"](RuntimeError("CUDA out of memory")) == "memory"
assert ns["error_code"](NotImplementedError("unsupported operator")) == "operator"
assert ns["error_code"](ImportError()) == "dependencies"
`

test(
  '模拟 Python 推理设备与量化检测，按显存复用并释放模型，CPU 和核显分段运行',
  {
    skip: !python && '可设置 IMAGESTRIDE_TEST_PYTHON 指向本机 Python，仅需标准库',
  },
  () => {
    assert.ok(python && isAbsolute(python))
    const adapter = fileURLToPath(new URL('../../desktop/generation/qwen_worker.py', import.meta.url))
    const result = spawnSync(python, ['-I', '-S', '-B', '-c', fixture, adapter], {
      windowsHide: true,
      timeout: 15000,
      encoding: 'utf8',
    })
    assert.ifError(result.error)
    assert.equal(result.status, 0, result.stderr)
  },
)
