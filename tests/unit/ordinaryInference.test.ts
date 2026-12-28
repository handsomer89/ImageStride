import assert from 'node:assert/strict'
import { randomUUID, createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { createRequire } from 'node:module'
import { setImmediate } from 'node:timers/promises'
import test, { type TestContext } from 'node:test'

const require = createRequire(import.meta.url)
const { createInference } = require('../../desktop/ai/client.cjs')
function request() {
  return {
    task: 'faces',
    gpu: true,
    requestId: randomUUID(),
    width: 16,
    height: 16,
    rgba: new Uint8Array(16 * 16 * 4),
  }
}
class Utility extends EventEmitter {
  killed = 0
  posted = 0
  deviceIds?: number[]
  postMessage(message: { deviceIds?: number[] }) {
    this.posted++
    this.deviceIds = message.deviceIds
  }
  kill() {
    this.killed++
    this.emit('exit', 0)
  }
  done() {
    this.emit('message', { backend: 'CPU', ms: 5, fallback: false })
  }
}
function fixture(t: TestContext, path = async (_id: string) => 'stub', compact = false) {
  const workers: Utility[] = []
  const utilityProcess = {
    fork: () => {
      const proc = new Utility()
      workers.push(proc)
      return proc
    },
  }
  const client = createInference({ utilityProcess, store: { path }, compact })
  t.after(() => client.close())
  return { client, workers, utilityProcess }
}

test('取消排队预览立即归还六个名额中的一个，不等导出结束，不误杀活动请求', async (t) => {
  const { client, workers } = fixture(t)
  const rows = Array.from({ length: 6 }, request)
  const tasks = rows.map((row) => client.infer(row))
  await setImmediate()
  assert.throws(() => client.infer(request()), /多项任务/)
  assert.equal(client.releaseIdle(), false)
  const cancelled = assert.rejects(tasks[1], /已取消/)
  client.cancel(rows[1].requestId)
  const replacement = client.infer(rows[1])
  assert.equal(await Promise.race([cancelled.then(() => true), setImmediate(false)]), true)
  assert.equal(workers[0].posted, 1)
  assert.equal(workers[0].killed, 0)
  for (const i of [0, 2, 3, 4, 5]) {
    workers[0].done()
    await tasks[i]
    await setImmediate()
  }
  workers[0].done()
  await replacement
  assert.equal(workers.length, 1)
  assert.equal(workers[0].posted, 6)
  assert.equal(client.releaseIdle(), true)
  assert.equal(client.releaseIdle(), false)
  assert.equal(workers[0].killed, 1)
})

test('取消尚在检查路径的任务立即执行下一项，旧回调不影响复用同一编号的请求', async (t) => {
  const gate = Promise.withResolvers<string>()
  let first = true
  const { client, workers } = fixture(t, async () => {
    if (!first) return 'new'
    first = false
    return gate.promise
  })
  const row = request()
  const cancelled = assert.rejects(client.infer(row), /已取消/)
  client.cancel(row.requestId)
  const next = client.infer(row)
  await setImmediate()
  assert.equal(workers.length, 1)
  await cancelled
  gate.resolve('old')
  await setImmediate()
  assert.equal(workers[0].posted, 1)
  workers[0].done()
  await next
})

test('设备选择只转发主进程解析的编号，等待探测时仍能取消，CPU 任务跳过探测', async (t) => {
  const gate = Promise.withResolvers<number[]>()
  const device = new Utility()
  const calls: string[] = []
  const client = createInference({
    utilityProcess: { fork: () => device },
    store: { path: async () => 'test' },
    devices: (selection: string) => {
      calls.push(selection)
      return selection === 'auto' ? gate.promise : [1]
    },
  })
  t.after(() => client.close())
  const input = { ...request(), deviceIds: [99], deviceId: 99 }
  assert.throws(() => client.infer(input, [99]), /无效的显卡/)
  const pending = assert.rejects(client.infer(input, 'auto'), /已取消/)
  await setImmediate()
  client.cancel(input.requestId)
  await pending
  gate.resolve([0, 1])
  const next = client.infer(input, 'intel')
  await setImmediate()
  assert.equal(device.posted, 1)
  assert.deepEqual(device.deviceIds, [1])
  device.done()
  await next
  const cpu = client.infer({ ...input, gpu: false }, 'intel')
  await setImmediate()
  assert.deepEqual(calls, ['auto', 'intel'])
  assert.equal(device.deviceIds, undefined)
  device.done()
  await cpu
})

test('查询失败、挂起和取消均不延长旧进程的闲置期限，活跃推理不会被清退', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  for (const compact of [true, false]) {
    let status = 'ok'
    const gate = Promise.withResolvers<string>()
    const { client, workers } = fixture(
      t,
      async () => {
        if (status === 'missing') throw Error('missing')
        if (status === 'slow') return gate.promise
        return 'model'
      },
      compact,
    )
    const wait = compact ? 20000 : 60000
    const active = client.infer(request())
    await setImmediate()
    t.mock.timers.tick(wait + 1)
    assert.equal(workers[0].killed, 0)
    workers[0].done()
    await active
    t.mock.timers.tick(wait - 1)
    status = 'missing'
    await assert.rejects(client.infer(request()), /missing/)
    status = 'slow'
    const row = request()
    const pending = assert.rejects(client.infer(row), /已取消/)
    await setImmediate()
    assert.equal(client.releaseIdle(), false)
    t.mock.timers.tick(1)
    assert.equal(workers[0].killed, 1)
    client.cancel(row.requestId)
    await pending
    gate.resolve('stale')
    await setImmediate()
    assert.equal(workers.length, 1)
  }
})

test('挂起任务超时后，旧进程晚到的结果和退出事件不影响下一张', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { client, workers } = fixture(t)
  const stalled = assert.rejects(client.infer(request()), /超时/)
  const next = client.infer(request())
  await setImmediate()
  t.mock.timers.tick(179999)
  assert.equal(workers[0].killed, 0)
  t.mock.timers.tick(1)
  await stalled
  await setImmediate()
  assert.equal(workers[0].killed, 1)
  workers[0].done()
  workers[0].emit('exit')
  assert.equal(client.releaseIdle(), false)
  workers[1].done()
  await next
  assert.equal(workers.length, 2)
  assert.equal(client.releaseIdle(), true)
})

// Install inert CommonJS modules before evaluating the client under test.
// No ORT bindings, driver, model manifest, disk-backed model or app profile is used.
function replace(t: TestContext, id: string, exports?: unknown) {
  const key = require.resolve(id)
  const old = require.cache[key]
  if (exports === undefined) delete require.cache[key]
  else require.cache[key] = { id: key, filename: key, loaded: true, exports } as NodeJS.Module
  t.after(() => {
    if (old) require.cache[key] = old
    else delete require.cache[key]
  })
}

test('窗口关闭时取消队列并只关闭一次，生成前的回收钩子只处理空闲进程', async (t) => {
  const win = new EventEmitter()
  const { workers, utilityProcess } = fixture(t)
  let closed = 0
  const store = {
    path: async () => 'fake',
    close: () => {
      closed++
    },
  }
  replace(t, '../../desktop/models/store.cjs', { createModelStore: () => store })
  replace(t, '../../desktop/ai/adapters.cjs', {
    graphicsAdapters: async () => [],
    deviceOrder: () => [],
  })
  replace(t, '../../desktop/models/manifest.cjs', { manifest: [] })
  replace(t, '../../desktop/models/selection.cjs', {})
  replace(t, '../../desktop/models/service.cjs')
  t.mock.method(require('node:fs'), 'mkdirSync', () => {})
  const { createModelService } = require('../../desktop/models/service.cjs')
  const model = createModelService({ win, utilityProcess, app: { getPath: () => 'isolated' } })
  const first = model.handlers.inference(request())
  await setImmediate()
  assert.equal(model.releaseIdle(), false)
  workers[0].done()
  await first
  assert.equal(model.releaseIdle(), true)
  const running = assert.rejects(model.handlers.inference(request()), /已停止/)
  const queued = assert.rejects(model.handlers.inference(request()), /正在关闭/)
  await setImmediate()
  win.emit('closed')
  model.close()
  await Promise.all([running, queued])
  assert.equal(workers[1].killed, 1)
  assert.equal(closed, 1)
  await assert.rejects(model.handlers.inference(request()), /正在关闭/)
  assert.equal(workers.length, 2)
})

function runtimeFixture(t: TestContext) {
  const rows = { reads: 0, invalid: false, failed: new Set<string>(), created: [] as string[], released: 0 }
  const model = Buffer.from('fixture')
  const digest = createHash('sha256').update(model).digest('hex')
  const original = process.env.ORT_DISABLE_TELEMETRY
  t.after(() => {
    if (original === undefined) delete process.env.ORT_DISABLE_TELEMETRY
    else process.env.ORT_DISABLE_TELEMETRY = original
  })
  replace(t, 'onnxruntime-node', {
    env: {},
    listSupportedBackends: () => [{ name: 'dml', bundled: true }],
    Tensor: class {},
    InferenceSession: {
      create: async (
        _bytes: Buffer,
        { executionProviders: [provider] }: { executionProviders: (string | { name: string; deviceId: number })[] },
      ) => {
        const backend = typeof provider === 'string' ? provider : provider.name + '/' + provider.deviceId
        rows.created.push(backend)
        if (rows.failed.has(backend)) throw Error('backend')
        return {
          run: async () => ({ blend: { data: new Float32Array(3) } }),
          release: async () => {
            rows.released++
          },
        }
      },
    },
  })
  replace(t, '../../desktop/models/manifest.cjs', {
    definition: () => ({ bytes: model.length, sha256: digest }),
  })
  replace(t, '../../desktop/ai/yunet.cjs', { detectFaces: async () => [] })
  replace(t, '../../desktop/ai/matching/index.cjs', { identify: async () => ({}) })
  replace(t, '../../desktop/ai/depth.cjs', { estimate: async () => ({}) })
  replace(t, '../../desktop/ai/abpn/index.cjs', { buildSmoothing: (data: Buffer) => data })
  replace(t, '../../desktop/ai/runtime.cjs')
  const read = t.mock.method(require('node:fs/promises'), 'readFile', async () => {
    rows.reads++
    return rows.invalid ? Buffer.alloc(model.length) : model
  })
  const runtime = require('../../desktop/ai/runtime.cjs').createRuntime()
  read.mock.restore()
  const infer = (id: string, task: string, compact = false, gpu = true, deviceIds = [0]) =>
    runtime.infer({ id, task, compact, gpu, deviceIds, width: 1, height: 1, rgba: new Uint8ClampedArray(4) })
  return { rows, infer, runtime, clear: runtime.clear }
}

test('批量识别、匹配、匀肤只加载三次，深度、节省模式及切换后端释放旧会话', async (t) => {
  const { rows, infer, clear } = runtimeFixture(t)
  for (let i = 0; i < 4; i++) {
    await infer('yunet', 'faces')
    await infer('sface', 'identity')
    await infer('smooth', 'tone')
  }
  assert.equal(rows.reads, 3)
  assert.equal(rows.created.length, 3)
  assert.equal(rows.released, 0)
  await infer('depth', 'depth')
  assert.equal(rows.released, 3)
  await infer('yunet', 'faces', true)
  await infer('sface', 'identity', true)
  assert.equal(rows.released, 5)
  await infer('sface', 'identity', true, false)
  assert.equal(rows.released, 6)
  await clear()
  assert.equal(rows.created.length, rows.released)
})
test('损坏的文件不触发 CPU 重试，DirectML 失败只读一次，成功回退后复用 CPU', async (t) => {
  const { rows, infer, clear } = runtimeFixture(t)
  t.mock.method(console, 'warn', () => {})
  rows.invalid = true
  await assert.rejects(infer('yunet', 'faces'), /校验失败/)
  assert.equal(rows.reads, 1)
  assert.deepEqual(rows.created, [])
  rows.invalid = false
  rows.failed.add('dml/0')
  const result = await infer('yunet', 'faces')
  assert.ok(result.fallback)
  assert.equal(rows.reads, 2)
  assert.deepEqual(rows.created, ['dml/0', 'cpu'])
  await infer('yunet', 'faces')
  assert.equal(rows.reads, 2)
  await clear()
})
test('自动按设备重试，单个模型的失败不影响其他设备和模型，手动切换释放旧会话', async (t) => {
  const { rows, infer, clear } = runtimeFixture(t)
  t.mock.method(console, 'warn', () => {})
  rows.failed.add('dml/2')
  const on = (ids: number[]) => infer('yunet', 'faces', false, true, ids)
  const result = await on([2, 0])
  assert.equal(result.backend, 'DirectML')
  assert.equal(result.deviceId, 0)
  assert.equal(result.fallback, false)
  assert.deepEqual(rows.created, ['dml/2', 'dml/0'])
  assert.equal(rows.reads, 1)
  await on([2, 0])
  assert.equal(rows.created.length, 2)
  const fallback = await on([2])
  assert.equal(fallback.backend, 'CPU')
  assert.equal(fallback.fallback, true)
  assert.equal(fallback.deviceId, undefined)
  assert.equal(rows.released, 1)
  rows.failed.clear()
  assert.equal((await infer('sface', 'identity', false, true, [2])).deviceId, 2)
  assert.equal((await on([0])).deviceId, 0)
  assert.equal((await on([])).fallback, true)
  assert.equal((await infer('yunet', 'faces', false, false, [0])).fallback, false)
  assert.deepEqual(rows.created, ['dml/2', 'dml/0', 'cpu', 'dml/2', 'dml/0', 'cpu'])
  await clear()
  assert.equal(rows.released, 5)
})
test('两个后端均失败时不永久把模型标记为 CPU-only', async (t) => {
  const { rows, infer, clear } = runtimeFixture(t)
  t.mock.method(console, 'warn', () => {})
  rows.failed.add('dml/0').add('cpu')
  await assert.rejects(infer('yunet', 'faces'), /backend/)
  rows.failed.clear()
  assert.equal((await infer('yunet', 'faces')).backend, 'DirectML')
  assert.equal(rows.reads, 2)
  await clear()
})

test('实测首选 CPU 出错仍可转用可用显卡且只校验一次文件，手选可立即重试', async (t) => {
  const { rows, runtime, clear } = runtimeFixture(t)
  t.mock.method(console, 'warn', () => {})
  const request = {
    id: 'sface', task: 'identity', compact: true, gpu: true, deviceIds: [2, 1], measure: true,
    width: 112, height: 112, rgba: new Uint8ClampedArray(112 * 112 * 4),
  }
  rows.failed.add('cpu').add('dml/2')
  const result = await runtime.infer({ ...request, cpuFirst: true })
  assert.deepEqual(rows.created, ['cpu', 'dml/2', 'dml/1'])
  assert.equal(rows.reads, 1)
  assert.equal(result.backend, 'DirectML')
  assert.equal(result.deviceId, 1)
  assert.equal(result.fallback, false)
  assert.equal(result.failed.length, 2)
  rows.failed.clear()
  const manual = await runtime.infer({ ...request, deviceIds: [2], retry: true })
  assert.equal(manual.deviceId, 2)
  assert.equal(rows.released, 1)
  await clear()
})
