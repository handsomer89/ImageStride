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
cuda = Box(is_available=lambda: True, is_bf16_supported=lambda: True,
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
    clip.tokenizer.prompt = prompt
    for image in images.values():
        released.append(weakref.ref(image))
    return Tensor(), Tensor(), {"samples": Tensor()}

def reset_cache(enabled):
    assert enabled is False
    calls.append("clear-prefix")

mm = Box(unload_all_models=lambda: calls.append("unload"),
         get_torch_device=lambda: "cuda", intermediate_device=lambda: "cpu",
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
comfy = Box(options=Box(enable_args_parsing=lambda: None), sd=sd,
            model_management=mm, sample=sample, utils=utils)
nodes = Box(TextEncodeQwenImage21=Box(execute=encode),
            QwenImage21Cache=Box(execute=lambda m, *args: [m]))
sys.modules.update({"torch": Box(cuda=cuda, set_num_threads=lambda n: None,
                       zeros=lambda *a, **kw: Tensor(), tensor=lambda values, **kw: list(values),
                       uint8=0, float32=1, frombuffer=lambda *a, **kw: Tensor(),
                       isfinite=lambda tensor: tensor, inference_mode=contextlib.nullcontext),
                    "psutil": Box(virtual_memory=lambda: ram),
                    "comfy": comfy, "comfy.options": comfy.options,
                    "comfy.sd": sd, "comfy.sample": sample, "comfy.utils": utils,
                    "comfy.model_management": mm, "comfy_extras": Box(nodes_qwen=nodes),
                    "comfy_extras.nodes_qwen": nodes})
ns["watch_owner"] = lambda: None
ns["wire"] = io.BytesIO()
events = []
ns["event"] = lambda stage, **attrs: events.append(dict(stage=stage, **attrs))
header = dict(weights={k:k+".safetensors" for k in ("diffusion", "textEncoder", "vae")},
              variant="turbo", compact=False, cache={"mode":"gpu","reserveMiB":2560},
              prompt="first", negative="", seed=9, width=128, height=128,
              images=[[128, 128]], cfg=1, steps=8)

# No filesystem model reads. These are only metadata consumed by Engine.
class Weight:
    suffix = ".safetensors"
    def __init__(self, name):
        self.size = 7 * GiB if "diffusion" in name else 9 * GiB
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
assert submit(engine, dict(header, prompt="next", seed=88, images=[])) is engine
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
assert staged.clip_options == {"load_device": "cuda"}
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
comfy.quant_ops = Box(QUANT_ALGOS={"convrot_w4a4":{"comfy_tensor_layout":"layout"}},
                      get_layout_class=lambda name: object if name == "layout" else None)
sys.modules["comfy.quant_ops"] = comfy.quant_ops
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
`

test(
  '模拟 Python 适配器复用三份权重，释放参考张量、分词器与前缀，显存告急后卸载',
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
