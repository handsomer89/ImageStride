import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test, { type TestContext } from 'node:test'

const require = createRequire(import.meta.url)
const { detectHardware: detect, planFor, previewMemory } = require('../../desktop/performance.cjs')
const { parseAdapters, queryAdapters, deviceOrder } = require('../../desktop/ai/adapters.cjs')
const detectHardware = () => detect(() => undefined)
const system = 'Q:\\Windows\\System32'
const primary = system + '\\nvidia-smi.exe'
const legacy = 'Q:\\Program Files\\NVIDIA Corporation\\NVSMI\\nvidia-smi.exe'
const memory = { ramGiB: 31.25, availableGiB: 15.5 }

test('预览与预读同时受系统、进程额度和实时余量约束，零余量不能回退为主机空闲量', t => {
  const host = isolate(t)
  const GiB = 1024 ** 3
  let limit = 16 * GiB, free = 3 * GiB
  t.mock.method(process, 'constrainedMemory', () => limit)
  t.mock.method(process, 'availableMemory', () => free)
  assert.deepEqual(previewMemory(), { ramGiB: 16, availableGiB: 3 })
  free = 0
  assert.equal(previewMemory().availableGiB, 0)
  limit = 0
  assert.deepEqual(previewMemory(), memory)
  limit = 64 * GiB
  free = 12 * GiB
  host.available = 1.5
  assert.deepEqual(previewMemory(), { ...memory, availableGiB: 1.5 })
})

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

test('DXGI 识别 AMD、Intel 核显和 NVIDIA，按专用显存择优，不改变 DirectML 编号', async (t) => {
  const stub = isolate(t)
  const intel = { index: 0, vendor: 0x8086, name: 'Intel Graphics', device: 1, subsystem: 2,
    dedicated: 128 * 2 ** 20, shared: 16 * 2 ** 30 }
  const amd = { ...intel, index: 2, vendor: 0x1002, name: 'AMD Radeon', dedicated: 8 * 2 ** 30 }
  const nvidia = { ...intel, index: 3, vendor: 0x10de, name: 'NVIDIA RTX', dedicated: 16 * 2 ** 30 }
  stub.stdout = JSON.stringify([intel, amd])
  const hardware = await detect(queryAdapters)
  assert.equal(hardware.vendor, 'amd')
  assert.equal(hardware.vramGiB, 8)
  const [first, second] = hardware.adapters
  assert.equal(first.gpu, 'AMD Radeon')
  assert.equal(second.vendor, 'intel')
  assert.equal(second.vramGiB, 0.125)
  assert.equal(second.sharedGiB, 16)
  assert.deepEqual(deviceOrder(hardware.adapters, 'auto'), [2, 0])
  assert.deepEqual(deviceOrder(hardware.adapters, second.key), [0])
  assert.deepEqual(deviceOrder(hardware.adapters, 'stale'), [2, 0])
  assert.equal(stub.calls.length, 1)
  const call = stub.calls[0]
  assert.equal(call.file, system + '\\WindowsPowerShell\\v1.0\\powershell.exe')
  assert.equal(call.options.cwd, system)
  assert.equal(call.options.shell, false)
  assert.equal(call.options.windowsHide, true)
  assert.ok(Number(call.options.timeout) <= 5000 && Number(call.options.maxBuffer) <= 32768)
  assert.deepEqual(call.args.slice(0, 4), ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command'])
  assert.match(call.args[4], /D3D12CreateDevice/)
  assert.match(call.args[4], /EnumAdapters1/)
  const cards = parseAdapters(JSON.stringify([{ ...amd, index: 0 }, { ...intel, index: 2 }, nvidia]))
  assert.deepEqual(deviceOrder(cards, 'auto'), [3, 0, 2])
  assert.deepEqual(deviceOrder(cards, second.key), [2])
  assert.equal(cards[0].vendor, 'nvidia')
  assert.deepEqual(deviceOrder([], 'auto'), [])
  assert.deepEqual(deviceOrder(undefined, 'auto'), [])
  for (const malformed of [null, {}, [intel, intel], [{ ...intel, index: -1 }], [{ ...amd, shared: '10' }]])
    assert.equal(parseAdapters(JSON.stringify(malformed)), undefined)
})

test('DXGI 缺失、受限或无可用设备时仍保留安全的默认路径', async (t) => {
  const stub = isolate(t)
  stub.stdout = '[]'
  assert.deepEqual(await detect(queryAdapters), { ...memory, adapters: [] })
  stub.failure = Error('ETIMEDOUT')
  assert.equal(await queryAdapters(), undefined)
  stub.calls.length = 0
  stub.link = true
  assert.equal(await queryAdapters(), undefined)
  stub.link = false
  stub.location = () => 'Q:\\Users\\Public\\powershell.exe'
  assert.equal(await queryAdapters(), undefined)
  assert.equal(stub.calls.length, 0)
})

test('NVML 后备探测只运行固定本地路径的只读查询，禁用 shell 并设置超时与输出上限', async (t) => {
  const stub = isolate(t)
  const result = detectHardware()
  assert.equal(stub.calls.length, 0)
  assert.deepEqual(await result, { ...memory, gpu: 'NVIDIA GeForce RTX 5070 Ti', vramGiB: 16303 / 1024, vendor: 'nvidia' })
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

test('NVML 后备探测仅兼容标准安装目录，链接、异常根目录及其他平台都只返回内存', async (t) => {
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

test('NVML 后备结果不相加，无法确认默认显存或驱动超时时不虚报容量', async (t) => {
  const stub = isolate(t)
  stub.stdout = '1, 24576, NVIDIA B\n0, 8192, NVIDIA A\n'
  assert.deepEqual(await detectHardware(), { ...memory, gpu: 'NVIDIA A', vramGiB: 8, vendor: 'nvidia' })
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
