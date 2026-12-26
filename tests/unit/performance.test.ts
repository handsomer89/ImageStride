import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test, { type TestContext } from 'node:test'

const require = createRequire(import.meta.url)
const { detectHardware, planFor } = require('../../desktop/performance.cjs')
const system = 'Q:\\Windows\\System32'
const primary = system + '\\nvidia-smi.exe'
const legacy = 'Q:\\Program Files\\NVIDIA Corporation\\NVSMI\\nvidia-smi.exe'
const memory = { ramGiB: 31.25, availableGiB: 15.5 }

type ProbeCall = { file: string; args: string[]; options: Record<string, unknown> }

// No real drive, executable, model or GPU is needed, including on Windows.
function isolate(t: TestContext) {
  const old = process.env.SystemRoot
  process.env.SystemRoot = 'Q:\\Windows'
  t.after(() => {
    if (old === undefined) delete process.env.SystemRoot
    else process.env.SystemRoot = old
  })
  const os = require('node:os')
  const fs = require('node:fs/promises')
  const child = require('node:child_process')
  const stub = {
    platform: 'win32',
    available: memory.availableGiB,
    location: (file: string) => file,
    link: false,
    stdout: '0, 16303, NVIDIA GeForce RTX 5070 Ti\r\n',
    failure: null as Error | null,
    paths: [] as string[],
    calls: [] as ProbeCall[],
  }
  t.mock.method(os, 'platform', () => stub.platform)
  t.mock.method(os, 'totalmem', () => memory.ramGiB * 1024 ** 3)
  t.mock.method(os, 'freemem', () => stub.available * 1024 ** 3)
  t.mock.method(fs, 'realpath', async (file: string) => {
    stub.paths.push(file)
    return stub.location(file)
  })
  t.mock.method(fs, 'lstat', async () => ({ isFile: () => true, isSymbolicLink: () => stub.link }))
  t.mock.method(
    child,
    'execFile',
    (
      file: string,
      args: string[],
      options: Record<string, unknown>,
      reply: (error: Error | null, text: string) => void,
    ) => {
      stub.calls.push({ file, args, options })
      queueMicrotask(() => reply(stub.failure, stub.stdout))
    },
  )
  return stub
}

test('硬件探测只运行固定本地路径的只读查询，禁用 shell 并设置超时与输出上限', async (t) => {
  const stub = isolate(t)
  const result = detectHardware()
  assert.equal(stub.calls.length, 0)
  assert.deepEqual(await result, { ...memory, gpu: 'NVIDIA GeForce RTX 5070 Ti', vramGiB: 16303 / 1024 })
  assert.equal(stub.calls.length, 1)
  const { file, args, options } = stub.calls[0]
  assert.equal(file, primary)
  assert.deepEqual(args, ['--query-gpu=index,memory.total,name', '--format=csv,noheader,nounits'])
  assert.equal(options.cwd, system)
  assert.equal(options.shell, false)
  assert.equal(options.windowsHide, true)
  assert.ok(Number(options.timeout) > 0 && Number(options.timeout) <= 1500)
  assert.ok(Number(options.maxBuffer) > 0 && Number(options.maxBuffer) <= 16384)
  assert.deepEqual(options.env, {
    SystemRoot: 'Q:\\Windows',
    WINDIR: 'Q:\\Windows',
    ProgramFiles: 'Q:\\Program Files',
    PATH: system,
  })
})

test('仅兼容标准安装目录，无 NVIDIA、链接、异常根目录及其他平台都只返回内存', async (t) => {
  const stub = isolate(t)
  stub.location = (file) => (file === primary ? 'Q:\\Users\\Public\\nvidia-smi.exe' : file.toLowerCase())
  assert.equal((await detectHardware()).vramGiB, 16303 / 1024)
  assert.deepEqual(stub.paths, [primary, legacy])
  assert.equal(stub.calls[0].file, legacy)
  stub.calls.length = 0
  stub.link = true
  assert.deepEqual(await detectHardware(), memory)
  stub.link = false
  stub.location = () => {
    throw Error('ENOENT')
  }
  assert.deepEqual(await detectHardware(), memory)
  stub.paths.length = 0
  for (const root of [
    '',
    'Windows',
    '\\\\remote\\Windows',
    'Q:\\Users\\test\\Windows',
    'Q:\\Windows\\..\\Windows',
  ]) {
    process.env.SystemRoot = root
    assert.deepEqual(await detectHardware(), memory)
  }
  process.env.SystemRoot = 'Q:\\Windows'
  stub.platform = 'linux'
  assert.deepEqual(await detectHardware(), memory)
  assert.deepEqual(stub.paths, [])
  assert.deepEqual(stub.calls, [])
})

test('多卡不相加也不选最大，无法确认默认显存或驱动超时时不虚报容量', async (t) => {
  const stub = isolate(t)
  stub.stdout = '1, 24576, NVIDIA B\n0, 8192, NVIDIA A\n'
  assert.deepEqual(await detectHardware(), { ...memory, gpu: 'NVIDIA A', vramGiB: 8 })
  for (const text of [
    '0, 24576, NVIDIA A\n1, 8192, NVIDIA B',
    '0, 8192, NVIDIA A\n0, 8192, NVIDIA B',
    '0, 8192, NVIDIA A\n1, [N/A], Unknown',
    '1, 8192, NVIDIA A',
    '0, 0, NVIDIA A',
    '0, -512, NVIDIA A',
    '0, N/A, NVIDIA A',
    '0, 12 GiB, NVIDIA A',
    '0, 16384, Unknown',
    'Failed to initialize NVML',
    '',
  ]) {
    stub.stdout = text
    assert.deepEqual(await detectHardware(), memory, text)
  }
  stub.failure = Error('ETIMEDOUT')
  stub.stdout = '0, 16384, NVIDIA A'
  stub.calls.length = 0
  assert.deepEqual(await detectHardware(), memory)
  assert.equal(stub.calls.length, 1)
})

const hardware = (vramGiB: number, ramGiB: number, availableGiB: number) => ({
  vramGiB,
  ramGiB,
  availableGiB,
})
test('自动档兼顾系统保留量，8/12/16 GiB 分别按需释放、内存复用、显存短时复用', () => {
  const cases = [
    [hardware(6, 32, 24), 'economy', 512, true, 'off', true],
    [hardware(8, 16, 10), 'economy', 512, true, 'off', true],
    [hardware(8, 32, 20), 'economy', 768, true, 'off', true],
    [hardware(16, 15.8, 12), 'economy', 512, true, 'off', true],
    [hardware(11.91, 23.35, 12), 'balanced', 768, true, 'cpu', false],
    [hardware(12, 32, 18), 'balanced', 768, true, 'cpu', false],
    [hardware(16, 24, 14), 'balanced', 768, true, 'cpu', false],
    [hardware(16303 / 1024, 31.27, 16), 'fast', 1024, false, 'gpu', false],
    [hardware(24, 64, 40), 'fast', 1024, false, 'gpu', false],
  ] as const
  for (const [hw, id, resolution, compact, cache, int4] of cases) {
    const plan = planFor(Object.freeze(hw), 'auto')
    assert.equal(plan.id, id)
    assert.equal(plan.resolution, resolution)
    assert.equal(plan.compact, compact)
    assert.equal(plan.cache.mode, cache)
    assert.equal(plan.recommendInt4, int4)
    assert.ok(plan.reason.length > 0)
    assert.ok(plan.cache.reserveMiB >= 1280 && plan.cache.reserveMiB <= 8192)
    if (cache === 'off') assert.equal(plan.cache.idleMs, 0)
    else assert.ok(plan.cache.idleMs > 0 && plan.cache.idleMs <= (cache === 'cpu' ? 180000 : 90000))
    assert.deepEqual(planFor(hw, 'fast'), plan)
  }
})

test('手选档位只能限制复用，内存压力和未确认的硬件优先降级，不沿用上次结果', () => {
  const ample = hardware(16, 32, 16)
  assert.equal(planFor(ample, 'balanced').cache.mode, 'cpu')
  assert.equal(planFor(ample, 'economy').cache.mode, 'off')
  assert.equal(planFor(hardware(16, 32, 10), 'fast').id, 'balanced')
  for (const hw of [
    null,
    {},
    memory,
    hardware(NaN, 32, 20),
    hardware(16, Infinity, 20),
    hardware(16, 32, -1),
    hardware(16, 32, 3),
    hardware(24, 64, 10),
  ]) {
    for (const profile of ['auto', 'economy', 'balanced', 'fast']) {
      const plan = planFor(hw, profile)
      assert.equal(plan.id, 'economy')
      assert.equal(plan.cache.mode, 'off')
      assert.equal(plan.resolution, 512)
      assert.equal(plan.recommendInt4, false)
    }
  }
  assert.equal(planFor(ample).cache.mode, 'gpu')
})
