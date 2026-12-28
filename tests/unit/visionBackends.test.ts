import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { compileFunction } from 'node:vm'

const source = new URL('../../desktop/ai/runtime.cjs', import.meta.url)
const require = createRequire(source)
const { createSelector } = require('./selection.cjs')
const { createSampleCache } = require('./sample-cache.cjs')
const { attempts, availableProviders, retryDelay } = require('./providers.cjs')
const { parseAdapters } = require('./adapters.cjs')
const { createInference } = require('./client.cjs')
const filename = 'vision-backends-v1.json'
const gpu = { key: 'a', deviceId: 2, gpu: 'Primary adapter', driver: '0000000000000001', vramGiB: 8 }
const small = { key: 'b', deviceId: 1, gpu: 'Secondary adapter', vramGiB: 2 }
const input = { id: 'sface', deviceIds: [2, 1], gpu: true, width: 112, height: 112 }
const stats = (id: number | null, cold: boolean, sampleMs: number | number[], memoryMiB = 1) => ({
  backend: id === null ? 'CPU' : 'DirectML', deviceId: id ?? undefined, cold, sampleMs, memoryMiB, failed: [],
})

async function temporary(t: TestContext, beforeClose?: () => Promise<void>) {
  const profile = await mkdtemp(join(tmpdir(), 'imagestride-vision-'))
  t.after(async () => {
    await beforeClose?.()
    await rm(profile, { recursive: true, force: true })
  })
  return profile
}

async function fixture(t: TestContext, compact = false) {
  const profile = await temporary(t, () => selector.flush())
  const system = { time: 100000000, free: 8192 }
  const options = { profile, version: 'v1', compact, now: () => system.time, freeMiB: () => system.free }
  const selector = createSelector(options)
  await selector.load()
  function plan(request = input, preferred = 'auto', queued = false) {
    return selector.plan({ ...request, compact }, [gpu, small], preferred, queued)
  }
  function collect(id: number | null, cold: number, warm: number, memoryMiB = 1) {
    for (const first of [true, false, false]) {
      const selected = plan()
      assert.equal(selected.options.cpuFirst ? null : selected.options.deviceIds[0], id)
      assert.equal(selected.record(stats(id, first, first ? cold : warm, memoryMiB)), 'sample')
    }
  }
  return { profile, options, plan, collect, selector, system }
}

test('DXGI 保留真实编号和驱动版本，排除软件适配器与 Basic Render Driver', () => {
  const row = { index: 0, name: 'Card', device: 1, vendor: 1, subsystem: 0, dedicated: 0, shared: 1024 }
  const devices = parseAdapters(JSON.stringify([
    { ...row, flags: 2 },
    { ...row, index: 1, vendor: 0x1414, device: 0x8c },
    { ...row, index: 5, driver: gpu.driver },
  ]))
  assert.equal(devices.length, 1)
  assert.equal(devices[0].deviceId, 5)
  assert.equal(devices[0].driver, gpu.driver)
  assert.equal(parseAdapters(JSON.stringify([{ ...row, flags: 'bad' }])), undefined)
})

test('只用明确随包提供的执行器，未识别或未捆绑时不会报告 DML 或 CUDA', () => {
  const providers = (bundled: boolean) => availableProviders({ listSupportedBackends: () => [
    { name: 'cpu', bundled: true }, { name: 'dml', bundled }, { name: 'cuda', bundled: true },
  ] })
  const names = (p: object, options = input) => attempts(options, p).map(({ name }: { name: string }) => name)
  assert.deepEqual(names(availableProviders({})), ['cpu'])
  assert.deepEqual(names(providers(false)), ['cpu'])
  assert.deepEqual(names(providers(true)), ['dml', 'dml', 'cpu'])
  assert.deepEqual(names(providers(true), { ...input, gpu: false }), ['cpu'])
  assert.deepEqual(attempts({ gpu: true }, providers(true)), [{ name: 'cpu', label: 'CPU' }])
  assert.deepEqual(attempts({ ...input, deviceIds: [] }, providers(true)), [{ name: 'cpu', label: 'CPU' }])
  assert.deepEqual(attempts({ ...input, cpuFirst: true }, providers(true)).map((x: { name: string }) => x.name),
    ['cpu', 'dml', 'dml'])
})

test('少显存卡按冷热实测胜出，重启按物理卡重排；应用、模型、驱动、内存模式或过期使结果失效', async (t) => {
  const { profile, options, plan, collect, selector, system } = await fixture(t)
  collect(2, 50, 20)
  collect(1, 60, 4)
  collect(null, 5, 30)
  for (let n = 0; n < 10; n++) {
    const selected = plan()
    assert.deepEqual(selected.options.deviceIds, [1, 2])
    assert.equal(selected.record(stats(1, false, 4)), 'measured')
  }
  await selector.flush()
  const data = await readFile(join(profile, filename), 'utf8')
  assert.equal(JSON.parse(data).length, 3)
  assert.doesNotMatch(data, /sface|Primary|Secondary|driver|gpu|deviceId|width|rgba|embedding/)
  const cards = [gpu, { ...small, deviceId: 7 }]
  const request = { ...input, deviceIds: [2, 7] }
  const restart = createSelector(options)
  await restart.load()
  assert.deepEqual(restart.plan(request, cards, 'auto', true).options.deviceIds, [7, 2])
  assert.equal(restart.plan(request, [gpu, { ...cards[1], driver: 'v2' }], 'auto', true).options.deviceIds[0], 2)
  assert.equal(restart.plan({ ...request, id: 'depth' }, cards).options.deviceIds[0], 2)
  for (const change of [{ version: 'v2' }, { compact: true }]) {
    const newer = createSelector({ ...options, ...change })
    await newer.load()
    assert.deepEqual(newer.plan(request, cards).options.deviceIds, [2, 7])
  }
  system.time += 31 * 86400000
  assert.deepEqual(restart.plan(request, cards).options.deviceIds, [2, 7])
})

test('节省模式只试首卡和 CPU；无冷热证据、时间差小或连续冷启动时保留默认卡', async (t) => {
  const { plan, collect } = await fixture(t, true)
  collect(2, 100, 20)
  const cpu = plan()
  assert.equal(cpu.options.cpuFirst, true)
  assert.equal(cpu.record(stats(null, true, 95)), 'sample')
  assert.equal(plan().record(stats(null, false, 20)), 'sample')
  assert.equal(plan().record(stats(null, false, 20)), 'sample')
  assert.equal(plan().options.cpuFirst, false)
  assert.equal(plan().record(stats(2, false, 23)), 'default')
  const { plan: cold } = await fixture(t, true)
  for (let i = 0; i < 3; i++) assert.equal(cold().record(stats(2, true, 200)), 'sample')
  assert.equal(cold().record(stats(2, true, 200)), 'default')
})

test('冷启动和资源压力计入成本，CPU 优选与 CPU 回退分开，排队、低内存和大请求不主动换卡', async (t) => {
  const { plan, collect, system } = await fixture(t)
  collect(2, 120, 10, 1500)
  system.free = 1024
  assert.equal(plan().record(stats(2, false, 10)), 'default')
  system.free = 8192
  assert.equal(plan(input, 'auto', true).record(stats(2, false, 10)), 'default')
  collect(1, 200, 5)
  collect(null, 15, 35)
  // Similar combined times with ample free RAM. Under pressure the largest
  // observed process increase penalizes the card, so CPU wins.
  assert.equal(plan().record(stats(2, false, 10)), 'default')
  system.free = 1024
  const measured = plan()
  assert.equal(measured.options.cpuFirst, true)
  assert.equal(measured.record(stats(null, true, 15)), 'measured')
  system.free = 8192
  for (const id of ['biref', 'drunet', 'detail', 'smooth', 'matte', 'abpn']) {
    const heavy = { ...input, id, width: 1024, height: 1024 }
    for (const first of [true, false, false]) assert.equal(plan(heavy).record(stats(2, first, 10)), 'default')
    assert.equal(plan(heavy).options.deviceIds[0], 2)
  }
})

test('YuNet 比较相同的 640² 模型调用；1600 输入不会主动换卡测试，节省模式小图可产生对比', async (t) => {
  const { plan } = await fixture(t, true)
  const large = { ...input, id: 'yunet', width: 1600, height: 1100 }
  assert.equal(plan(large).record(stats(2, true, [120, 18, 20])), 'default')
  assert.equal(plan(large).options.cpuFirst, false)
  const tiny = { ...large, width: 640, height: 480 }
  assert.equal(plan(tiny).options.cpuFirst, true)
  assert.equal(plan(tiny).record(stats(null, true, [15, 10])), 'sample')
  assert.equal(plan(tiny).record(stats(null, false, [11])), 'sample')
  assert.equal(plan(large).record(stats(null, true, [15, 11, 10])), 'measured')
})

test('失败缓存按卡与输入尺寸隔离，手选立即重试，自动到期恢复，不同模型与 GPU 禁用互不干扰', async (t) => {
  const { plan, system, selector, options } = await fixture(t)
  const normal = { ...input, id: 'matte', width: 1024, height: 768 }
  const fail = () => plan(normal).record({ ...stats(1, true, 15), failed: [{ name: 'dml', deviceId: 2 }] })
  assert.equal(fail(), 'default')
  assert.deepEqual(plan(normal).options.deviceIds, [1])
  assert.deepEqual(plan(input).options.deviceIds, [2, 1])
  assert.deepEqual(plan({ ...normal, width: 512 }).options.deviceIds, [2, 1])
  await selector.flush()
  const restart = createSelector(options)
  await restart.load()
  assert.deepEqual(restart.plan(normal, [gpu, small]).options.deviceIds, [1])
  const manual = plan({ ...normal, deviceIds: [2] }, 'a')
  assert.equal(manual.options.retry, true)
  assert.deepEqual(manual.options.deviceIds, [2])
  assert.equal(manual.record(stats(2, true, 15)), 'manual')
  assert.deepEqual(plan(normal).options.deviceIds, [2, 1])
  fail()
  system.time += retryDelay
  assert.deepEqual(plan(normal).options.deviceIds, [2, 1])
  assert.equal(plan({ ...input, gpu: false }), undefined)
  assert.equal(plan({ ...input, gpu: false }, 'cpu').options.cpuFirst, true)
  assert.equal(plan({ ...input, deviceIds: [99] }), undefined)
})

test('缓存损坏、超限和写入失败均安全，合并并发保存只留下有界统计', async (t) => {
  const profile = await temporary(t)
  const file = join(profile, filename)
  const key = '0'.repeat(64)
  for (const text of ['{', '[null]', '[{"key":"bad"}]', '[' + ' '.repeat(65536) + ']']) {
    await writeFile(file, text)
    const cache = createSampleCache(profile, Date.now)
    await cache.load()
    assert.equal(cache.get(key), undefined)
  }
  const cache = createSampleCache(profile, Date.now)
  await cache.load()
  for (let i = 0; i < 250; i++) cache.put(i.toString(16).padStart(64, '0'), { failed: true })
  await cache.flush()
  assert.deepEqual(await readdir(profile), [filename])
  const data = await readFile(file)
  assert.ok(data.length <= 65536)
  assert.equal(JSON.parse(data.toString()).length, 192)
  assert.equal(cache.get(key), undefined)
  const unavailable = createSampleCache(join(profile, 'missing'), Date.now)
  await unavailable.load()
  unavailable.put(key, { failed: true })
  await unavailable.flush()
  assert.equal(unavailable.get(key).failed, true)
})

test('队列不在创建时探测或推理，单个请求只发一次，主进程覆盖伪造的选择和采样字段', async (t) => {
  const sent: Record<string, unknown>[] = []
  let probes = 0
  class Worker extends EventEmitter {
    postMessage(message: Record<string, unknown>) {
      sent.push(message)
      queueMicrotask(() => this.emit('message', {
        backend: message.gpu ? 'DirectML' : 'CPU', ms: 5, fallback: false,
        ...(message.measure ? stats(message.gpu ? 2 : null, true, 5) : {}),
      }))
    }
    kill() { this.emit('exit', 0) }
  }
  const profile = await temporary(t, () => client.close())
  const client = createInference({
    profile, version: 'v1', compact: true, utilityProcess: { fork: () => new Worker() },
    store: { path: async () => 'trusted' },
    adapters: async () => [gpu, small],
    devices: async () => { probes++; return [2, 1] },
  })
  const request = {
    ...input, task: 'identity', rgba: new Uint8Array(112 * 112 * 4), cpuFirst: true, measure: false,
    deviceIds: [50], retry: false, location: 'untrusted',
  }
  assert.equal(probes, 0)
  assert.equal(sent.length, 0)
  assert.deepEqual(await readdir(profile), [])
  const gpuResult = await client.infer(request, 'auto')
  assert.deepEqual(sent[0].deviceIds, [2, 1])
  assert.equal(sent[0].location, 'trusted')
  // If the cache read exceeds 25 ms the trusted initial order is used.
  assert.notEqual(sent[0].cpuFirst, true)
  assert.notEqual(sent[0].measure, false)
  assert.equal(gpuResult.sampleMs, undefined)
  assert.equal(gpuResult.failed, undefined)
  const manual = await client.infer(request, 'cpu')
  assert.equal(sent[1].gpu, false)
  assert.equal(manual.selection, 'manual')
  assert.equal(sent.length, 2)
  assert.equal(probes, 1)
  const disabled = await client.infer(request, 'auto', false)
  assert.equal(disabled.selection, 'default')
  assert.equal(sent[2].measure, undefined)
  assert.equal(sent[2].cpuFirst, undefined)
  const selected = await client.infer(request, 'a', false)
  assert.equal(selected.selection, 'manual')
  assert.equal(sent[3].measure, undefined)
  assert.equal(sent[3].retry, true)
})

// A single ReduceMean over RGB. Construct the ONNX protobuf locally instead
// of downloading a checkpoint or adding a model fixture to the repository.
function meanGraph() {
  function int(n: number): Buffer {
    return n < 128 ? Buffer.from([n]) : Buffer.concat([Buffer.from([128 | (n & 127)]), int(n >> 7)])
  }
  function field(id: number, value: number | string | Buffer) {
    if (typeof value === 'number') return Buffer.concat([int(8 * id), int(value)])
    const bytes = Buffer.from(value)
    return Buffer.concat([int(8 * id + 2), int(bytes.length), bytes])
  }
  const tensor = (name: string, channels: number) => {
    const shape = Buffer.concat([1, channels, 32, 32].map((n) => field(1, field(1, n))))
    const type = field(1, Buffer.concat([field(1, 1), field(2, shape)]))
    return Buffer.concat([field(1, name), field(2, type)])
  }
  const axes = Buffer.concat([field(1, 'axes'), field(8, 1), field(20, 7)])
  const node = Buffer.concat([field(1, 'input'), field(2, 'output'), field(4, 'ReduceMean'), field(5, axes)])
  const graph = Buffer.concat([field(1, node), field(2, 'mean'), field(11, tensor('input', 3)), field(12, tensor('output', 1))])
  return Buffer.concat([field(1, 8), field(7, graph), field(8, field(2, 11))])
}

async function meanRuntime(t: TestContext) {
  const dir = await temporary(t)
  const location = join(dir, 'mean.onnx')
  const graph = meanGraph()
  await writeFile(location, graph)
  const definition = () => ({ bytes: graph.length, sha256: createHash('sha256').update(graph).digest('hex') })
  const module = { exports: {} as typeof import('../../desktop/ai/runtime.cjs') }
  const run = compileFunction(await readFile(source, 'utf8'), ['require', 'module', 'process', 'console'])
  // Only substitute the manifest entry. The native ORT library, file reader,
  // hash check, session options and output checks are the shipped code.
  run((id: string) => id === '../models/manifest.cjs' ? { definition } : require(id), module, process, console)
  const runtime = module.exports.createRuntime()
  t.after(() => runtime.clear())
  return { dir, graph, runtime, location }
}

test('真实 ORT CPU 加载临时小图、验证冷暖会话与输出，校验失败不改走其他执行器', async (t) => {
  const { graph, runtime, location } = await meanRuntime(t)
  const rgba = new Uint8Array(4 * 32 * 32).fill(255)
  const request = { task: 'matte', id: 'matte', location, width: 32, height: 32, rgba, gpu: true, cpuFirst: true, measure: true }
  const first = await runtime.infer(request)
  rgba.fill(0)
  const hot = await runtime.infer(request)
  for (const result of [first, hot]) {
    assert.equal(result.backend, 'CPU')
    assert.equal(result.fallback, false)
    assert.ok(Number.isFinite(result.sampleMs) && result.sampleMs >= 0)
    assert.ok(Number.isFinite(result.memoryMiB) && result.memoryMiB >= 0)
    assert.equal(result.mask.length, 1024)
  }
  assert.equal(first.cold, true)
  assert.equal(hot.cold, false)
  assert.ok(first.mask.every((v: number) => v === 255))
  assert.ok(hot.mask.every((v: number) => v === 0))
  t.diagnostic('ORT ' + require('onnxruntime-node').env.versions.node + ' CPU, ' + graph.length +
    ' bytes, cold ' + first.sampleMs.toFixed(2) + ' ms, warm ' + hot.sampleMs.toFixed(2) + ' ms')
  await runtime.clear()
  await writeFile(location, Buffer.alloc(graph.length))
  await assert.rejects(runtime.infer(request), /模型校验失败/)
})

test('已构建的独立 ORT helper 使用本机 CPU 通过真实管道处理连续两次推理', async (t) => {
  const { existsSync } = require('node:fs')
  const { helper, asset } = require('./cuda/install.cjs')
  if (!asset || !existsSync(helper)) return t.skip('请先运行 node desktop/ai/cuda/build.cjs')
  const root = join(require.resolve('onnxruntime-node/package.json'), '..', 'bin', 'napi-v6', process.platform, 'x64')
  const library = join(root, process.platform === 'linux' ? 'libonnxruntime.so.1' : 'onnxruntime.dll')
  const { openSession } = require('./cuda/session.cjs')
  const session = await openSession(library, 'cpu', 1, meanGraph(), false)
  t.after(() => session.release())
  assert.deepEqual(session.inputNames, ['input'])
  assert.deepEqual(session.outputNames, ['output'])
  for (const n of [1, 0.5]) {
    const input = { dims: [1, 3, 32, 32], data: new Float32Array(3 * 32 * 32).fill(n) }
    const { output } = await session.run({ input })
    assert.deepEqual(output.dims, [1, 1, 32, 32])
    assert.ok(output.data.every((value: number) => value === n))
    assert.ok(session.residentMiB > 0)
  }
})

test('CUDA 缺失时只重试 CPU，实际输出有效且故障按模型和执行器隔离', async (t) => {
  const { dir, location, runtime } = await meanRuntime(t)
  const warning = t.mock.method(console, 'warn', () => {})
  const request = {
    task: 'matte', id: 'matte', location, width: 32, height: 32, rgba: new Uint8Array(4 * 32 * 32).fill(255),
    gpu: true, deviceIds: ['cuda-0'], cudaDirectory: join(dir, 'absent'), measure: true,
  }
  const first = await runtime.infer(request)
  assert.equal(first.backend, 'CPU')
  assert.equal(first.fallback, true)
  assert.deepEqual(first.failed, [{ name: 'cuda', label: 'CUDA', deviceId: 0 }])
  assert.ok(first.mask.every((n: number) => n === 255))
  const warm = await runtime.infer(request)
  assert.equal(warm.cold, false)
  assert.deepEqual(warm.failed, [])
  await runtime.infer({ ...request, retry: true })
  assert.equal(warning.mock.callCount(), 2)
  assert.doesNotMatch(JSON.stringify(warning.mock.calls.map((call) => call.arguments)), /absent|mean\.onnx/)
})
