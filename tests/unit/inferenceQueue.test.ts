import { strict as assert } from 'node:assert'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { randomUUID } from 'node:crypto'
import { setImmediate } from 'node:timers/promises'
import { createInference, validRequest } from '../../desktop/ai/client.cjs'

function request() {
  return {
    task: 'denoise',
    variant: 'drunet',
    rgba: new Uint8ClampedArray(16 * 16 * 4),
    width: 16,
    height: 16,
    gpu: true,
    strength: 60,
    requestId: randomUUID(),
  }
}
class MockWorker extends EventEmitter {
  delayed = false
  killed = false
  count = 0
  postMessage() {
    this.count++
  }
  kill() {
    this.killed = true
    if (!this.delayed) this.emit('exit', 0)
  }
  done() {
    this.emit('message', { ms: 1, backend: 'CPU' })
  }
}
function harness(path = async () => 'model.onnx') {
  const progress: { requestId: string }[] = []
  const workers: MockWorker[] = []
  const client = createInference({
    utilityProcess: {
      fork: () => {
        const instance = new MockWorker()
        workers.push(instance)
        return instance
      },
    },
    store: { path },
    progress: (p: { requestId: string }) => progress.push(p),
  })
  return { workers, progress, client }
}
test('cancelling a queued preview leaves the active export and its progress alone', async (t) => {
  const { workers, progress, client } = harness()
  t.after(() => client.close())
  const a = request(),
    b = request()
  const original = client.infer(a)
  const preview = client.infer(b)
  await setImmediate()
  assert.throws(() => client.infer(a), /重复/)
  assert.ok(!validRequest({ ...a, requestId: 'invalid id' }))
  client.cancel()
  client.cancel(b.requestId)
  const rejected = assert.rejects(preview, /已取消/)
  workers[0].emit('message', { progress: { done: 1, total: 2 } })
  assert.equal(progress[0].requestId, a.requestId)
  assert.ok(!workers[0].killed)
  workers[0].done()
  await original
  await rejected
  assert.equal(workers[0].count, 1)
})
test('cancelling an active preview releases its worker before serving the next request', async (t) => {
  const { workers, client } = harness()
  t.after(() => client.close())
  const a = request()
  const first = client.infer(a)
  const second = client.infer(request())
  await setImmediate()
  workers[0].delayed = true
  client.cancel(a.requestId)
  await assert.rejects(first, /已停止/)
  await setImmediate()
  assert.equal(workers.length, 1)
  workers[0].done()
  workers[0].emit('exit', 0)
  await setImmediate()
  assert.equal(workers.length, 2)
  assert.ok(workers[0].killed)
  client.cancel(a.requestId)
  assert.ok(!workers[1].killed)
  workers[0].done()
  workers[1].done()
  await second
})
test('aborting during model verification never launches the utility process', async (t) => {
  const gate = Promise.withResolvers<string>()
  const { client, workers } = harness(() => gate.promise)
  t.after(() => client.close())
  const a = request()
  const task = client.infer(a)
  await setImmediate()
  client.cancel(a.requestId)
  gate.resolve('file')
  await assert.rejects(task, /已取消/)
  assert.equal(workers.length, 0)
})

test('charge backing buffers even for tiny views and reject overlapping replacement until delayed exit', async t => {
  const { client, workers } = harness()
  t.after(() => client.close())
  const huge = new ArrayBuffer(260 * 1024 ** 2)
  const input = { ...request(), rgba: new Uint8ClampedArray(huge, 0, 1024) }
  const a = client.infer(input)
  assert.throws(() => client.infer({ ...input, requestId: randomUUID() }), /多项任务/)
  await setImmediate()
  const worker = workers[0]
  worker.delayed = true
  client.cancel(input.requestId)
  await assert.rejects(a)
  await assert.rejects(client.infer(request()), /超时/)
  assert.throws(() => client.infer(request()), /超时/)
  assert.equal(workers.length, 1)
  worker.emit('exit', 0)
  const b = client.infer(request())
  await setImmediate()
  workers[1].done()
  await b
})
