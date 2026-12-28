import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { readFileSync } from 'node:fs'
import { compileFunction } from 'node:vm'
import { setImmediate } from 'node:timers/promises'
import { test } from 'node:test'
import ts from 'typescript'
import { createInference, validRequest } from '../../desktop/ai/client.cjs'
import { coverage, imageInput, pointInput } from '../../desktop/ai/sam/pixels.cjs'
import * as raster from '../../src/engine/masks/raster.ts'

const positive = { x: 0.25, y: 0.5, positive: true }
const negative = { x: 0.875, y: 0.75, positive: false }
const request = () => ({
  task: 'object',
  requestId: randomUUID(),
  gpu: false,
  width: 8,
  height: 6,
  rgba: new Uint8ClampedArray(8 * 6 * 4).fill(255),
  points: [{ ...positive }, { ...negative }],
})

test('点选请求限制像素、正负提示和字段，不允许自选图文件、附加数据或超出画面', () => {
  const good = request()
  assert.ok(validRequest(good))
  assert.ok(validRequest({ ...good, points: [{ x: 0, y: 1, positive: true }] }))
  assert.ok(
    validRequest({
      ...good,
      points: Array(24).fill(positive),
      width: 1024,
      height: 1024,
      rgba: new Uint8Array(1024 * 1024 * 4),
    }),
  )
  const unknown = [
    { location: 'foreign.onnx' },
    { encoderLocation: 'foreign.onnx' },
    { id: 'sam-encoder' },
    { variant: 'sam-decoder' },
    { strength: 25 },
    { mask_input: new Float32Array(8) },
    { width: 1025, height: 1, rgba: new Uint8Array(1025 * 4) },
    { height: 0 },
    { width: 0.5 },
    { rgba: new Uint8Array(good.rgba.byteLength + 4).subarray(4) },
    { rgba: new Uint8Array(new SharedArrayBuffer(good.rgba.byteLength)) },
    { gpu: 0 },
    { requestId: '../../weights' },
    { task: 'faces' },
  ]
  for (const v of unknown) assert.equal(validRequest({ ...good, ...v }), false)
  for (const points of [
    [],
    new Array(4),
    [negative],
    Array(25).fill(positive),
    null,
    [positive, null],
    [{ ...positive, x: -0.1 }],
    [{ ...positive, y: 1.01 }],
    [{ ...positive, x: NaN }],
    [{ ...positive, y: Infinity }],
    [{ ...positive, positive: 1 }],
    [{ ...positive, data: new Uint8Array(16) }],
    [{ ...positive, file: 'test.onnx' }],
  ])
    assert.equal(validRequest({ ...good, points }), false)
})

class Utility extends EventEmitter {
  posted: Record<string, unknown>[] = []
  killed = 0
  kill() {
    this.killed++
    this.emit('exit', 0)
  }
  postMessage(message: Record<string, unknown>) {
    this.posted.push(message)
  }
  done() {
    this.emit('message', { mask: new Uint8Array(48), backend: 'CPU', ms: 12, fallback: false })
  }
}

test('双组件都经模型库解析，排队点集不被后续点击修改，低内存空闲 12 秒即释放', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const looked: string[] = []
  const worker = new Utility()
  const client = createInference({
    utilityProcess: { fork: () => worker },
    compact: true,
    store: {
      path: async (id: string) => {
        looked.push(id)
        return 'local/' + id
      },
    },
  })
  t.after(() => client.close())
  const next = request()
  const a = client.infer(request())
  const b = client.infer(next)
  next.points[0].x = 0.7
  next.points.push(positive)
  await setImmediate()
  assert.deepEqual(looked, ['sam-encoder', 'sam-decoder'])
  assert.equal(worker.posted.length, 1)
  assert.equal(client.releaseIdle(), false)
  worker.done()
  await a
  await setImmediate()
  assert.deepEqual(looked, ['sam-encoder', 'sam-decoder', 'sam-encoder', 'sam-decoder'])
  const input = worker.posted[1]
  assert.equal(input.id, 'sam-decoder')
  assert.equal(input.location, 'local/sam-decoder')
  assert.equal(input.encoderLocation, 'local/sam-encoder')
  assert.deepEqual(input.points, [positive, negative])
  assert.equal('requestId' in input, false)
  worker.done()
  await b
  t.mock.timers.tick(11999)
  assert.equal(worker.killed, 0)
  t.mock.timers.tick(1)
  assert.equal(worker.killed, 1)
})

test('取消模型查询不启动子进程，排队中的其他任务还能继续', async (t) => {
  const gate = Promise.withResolvers<string>()
  const worker = new Utility()
  let hold = true
  const client = createInference({
    utilityProcess: { fork: () => worker },
    store: { path: async (id: string) => (hold && id === 'sam-decoder' ? gate.promise : id) },
  })
  t.after(() => client.close())
  const first = request()
  const rejected = assert.rejects(client.infer(first), /已取消/)
  await setImmediate()
  assert.equal(worker.posted.length, 0)
  client.cancel(first.requestId)
  hold = false
  const next = client.infer(request())
  await rejected
  gate.resolve('stale')
  await setImmediate()
  assert.equal(worker.posted.length, 1)
  assert.equal(worker.posted[0].location, 'sam-decoder')
  worker.done()
  await next
  assert.equal(client.releaseIdle(), true)
  assert.equal(worker.killed, 1)
})

test('RGB 按 ImageNet 和 CHW 归一化，整幅拉伸无补边，提示点沿各自坐标轴映射', () => {
  const data = imageInput(Uint8Array.of(255, 0, 64, 255, 0, 255, 120, 255), 2, 1)
  const n = 1024 * 1024
  const close = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-5)
  assert.equal(data.length, n * 3)
  close(data[0], (1 - 0.485) / 0.229)
  close(data[n - 1], -0.485 / 0.229)
  close(data[n], -0.456 / 0.224)
  close(data[2 * n - 1], (1 - 0.456) / 0.224)
  close(data[2 * n], (64 / 255 - 0.406) / 0.225)
  close(data[3 * n - 1], (120 / 255 - 0.406) / 0.225)
  close((data[511] + data[512]) / 2, (0.5 - 0.485) / 0.229)
  const { coords, labels } = pointInput([positive, negative, { x: 1, y: 0, positive: true }])
  assert.deepEqual([...coords], [256, 512, 896, 768, 1023, 0])
  assert.deepEqual([...labels], [1, 0, 1])
})

test('先插值再按 0 等值线细化，软边宽度随缩放变化且保留透明输入', () => {
  const logits = Float32Array.from({ length: 256 * 256 }, (_, i) => (i % 256) - 127.4)
  const width = 610,
    height = 317
  const rgba = new Uint8Array(width * height * 4).fill(255)
  rgba[(width - 1) * 4 + 3] = 0
  const mask = coverage(logits, rgba, width, height)
  assert.equal(mask.length, width * height)
  assert.equal(mask[3], 0)
  assert.equal(mask[width - 2], 255)
  assert.equal(mask[width - 1], 0)
  const edge = mask.filter((v: number) => v > 0 && v < 255)
  assert.ok(edge.length >= height && edge.length <= height * 2)
  assert.equal(mask[width - 2], mask[width * height - 2])
  assert.ok(coverage(logits.fill(0), rgba, width, height).every((v: number) => v === 0))
})

function renderer() {
  const path = new URL('../../src/engine/masks/objectSelection.ts', import.meta.url)
  const { outputText } = ts.transpileModule(readFileSync(path, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  })
  const installed = new Set(['sam-encoder', 'sam-decoder'])
  const calls: unknown[] = []
  const flags = { empty: false, short: false }
  const models = {
    installed: (id: string) => installed.has(id),
    infer: async (task: string, image: ImageData, gpu: boolean, options: unknown) => {
      calls.push([task, image.width, image.height, gpu, options])
      return {
        mask: new Uint8Array(flags.short ? 1 : image.width * image.height).fill(flags.empty ? 0 : 168),
      }
    },
  }
  const context = {
    drawImage() {},
    getImageData: (_x: number, _y: number, width: number, height: number) => ({ width, height }),
  }
  const small = { width: 1, height: 1, getContext: () => context }
  const document = { createElement: () => small }
  const exports = {}
  compileFunction(outputText, ['require', 'exports', 'document'])(
    (id: string) => (id === './raster' ? raster : models),
    exports,
    document,
  )
  return {
    installed,
    calls,
    flags,
    small,
    ...(exports as typeof import('../../src/engine/masks/objectSelection.ts')),
  }
}

test('选物接口只传缩小的全幅数据与点参数，返回等比例单通道选区并尊重取消', async () => {
  const api = renderer()
  const source = { width: 4032, height: 6048 } as HTMLCanvasElement
  assert.equal(api.objectReady(), true)
  const correction = { ...negative, filename: 'not transferred' }
  const result = await api.selectObject(source, [positive, correction], false)
  assert.deepEqual(api.calls, [
    ['object', 683, 1024, false, { points: [positive, negative], signal: undefined }],
  ])
  assert.equal(result.planes, 1)
  assert.equal(result.w, 683)
  assert.equal(result.h, 1024)
  assert.ok(raster.unpack(result).every((x) => x === 168))
  assert.equal(api.small.width * api.small.height, 1)
  assert.equal(source.width, 4032)
  await assert.rejects(api.selectObject(source, [negative], false), /先点击/)
  await assert.rejects(api.selectObject(source, Array(25).fill(positive), false), /24/)
  await assert.rejects(api.selectObject(source, [positive], false, AbortSignal.abort()), {
    name: 'AbortError',
  })
  assert.equal(api.calls.length, 1)
  api.flags.empty = true
  await assert.rejects(api.selectObject(source, [positive], false), /未选中/)
  api.flags.short = true
  await assert.rejects(api.selectObject(source, [positive], false), /尺寸无效/)
  api.installed.delete('sam-encoder')
  assert.equal(api.objectReady(), false)
  await assert.rejects(api.selectObject(source, [positive], false), /两个组件/)
})
