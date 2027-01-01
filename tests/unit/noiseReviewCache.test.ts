import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { compileFunction } from 'node:vm'
import ts from 'typescript'
import { blank } from '../../src/core/model.ts'
import { developDefaults, type DevelopSettings } from '../../src/engine/develop/settings.ts'
import { reviewKeys, reviewCenter, ReviewInference } from '../../src/engine/precision/noiseReviewCache.ts'
import { renderCpu } from '../../src/engine/precision/cpu.ts'
import { developMargin } from '../../src/engine/precision/noise.ts'
import { networkInput } from '../../src/engine/precision/noiseNetwork.ts'
import type { LinearSurface } from '../../src/engine/precision/surface.ts'

const ai = { ...developDefaults, neural: 57, model: 'denoise' } as const
test('左侧比较、右侧细节和模型输入按各自的依赖失效', () => {
  const keys = (changes: Partial<DevelopSettings> = {}, classic = false, area = '0,0,640,512;64',
    gpu = true, adapter = 'auto') => reviewKeys(area, { ...ai, ...changes }, classic, 200, gpu, adapter)
  const start = keys()
  const classic = keys({}, true)
  const center = (patch: Partial<DevelopSettings>, margin: number, area = '0,0,640,512') =>
    reviewKeys(area, { ...developDefaults, ...patch }, false, 200, false, 'auto', margin)
  const before = center({}, 0), adjusted = center({ luminance: 30 }, 2)
  assert.equal(before.baseline, adjusted.baseline)
  assert.notEqual(before.left, adjusted.left)
  assert.notEqual(before.baseline, center({ recover: true }, 2).baseline)
  assert.notEqual(before.baseline, center({ profile: { kind: 'portrait', amount: 50 } }, 2).baseline)
  assert.notEqual(before.baseline, center({}, 2, '1,0,640,512').baseline)
  assert.equal(classic.inference, start.inference)
  assert.equal(classic.right, start.right)
  assert.notEqual(classic.left, start.left)
  for (const patch of [{ neural: 60 }, { model: 'drunet' } as const]) {
    assert.equal(keys(patch, true).left, classic.left)
    assert.notEqual(keys(patch).inference, start.inference)
    assert.notEqual(keys(patch).right, start.right)
  }
  for (const patch of [{ amount: 25 }, { luminance: 38 }, { blotches: 90 }, { brightDetail: 80 }]) {
    assert.equal(keys(patch).left, start.left)
    assert.notEqual(keys(patch, true).left, classic.left)
    assert.equal(keys(patch).inference, start.inference)
    assert.notEqual(keys(patch).right, start.right)
  }
  const grade = keys({ profile: { kind: 'portrait', amount: 50 } })
  assert.notEqual(grade.left, start.left)
  assert.notEqual(grade.right, start.right)
  assert.equal(grade.inference, start.inference)
  assert.equal(grade.original, start.original)
  assert.notEqual(keys({ recover: true }).original, start.original)
  for (const other of [
    keys({ fbdd: 1 }), keys({ recover: true }), keys({}, false, '1,0,640,512;64'),
    keys({}, false, undefined, false), keys({}, false, undefined, true, 'adapter2'),
  ]) assert.notEqual(other.inference, start.inference)
})

test('模型计算中与完成后均复用，取消、晚到响应和失败不能污染下一次预览', async () => {
  const cache = new ReviewInference<number>()
  const slow = Promise.withResolvers<number>()
  let calls = 0, signal: AbortSignal
  const run = (key: string) => cache.run(key, s => {
    calls++
    signal = s
    return slow.promise
  })
  const first = run('a')
  assert.equal(run('a'), first)
  cache.keep('a')
  assert.equal(signal!.aborted, false)
  const next = cache.run('b', async () => 2)
  assert.equal(signal!.aborted, true)
  slow.resolve(1)
  await assert.rejects(first, { name: 'AbortError' })
  assert.equal(await next, 2)
  assert.equal(next, run('b'))
  assert.equal(calls, 1)
  cache.keep()
  assert.equal(cache.has('b'), false)
  await assert.rejects(cache.run('c', async () => { throw Error('broken') }), /broken/)
  assert.equal(cache.has('c'), false)
  assert.equal(await cache.run('c', async () => 4), 4)
})

function frame(width: number, height: number): LinearSurface {
  const data = new Uint16Array(3 * width * height)
  for (let i = 0; i < data.length; i++) data[i] = (i * 373 + (i % 773) * 23) & 65535
  return { width, height, data, scale: 1 }
}

test('原尺寸经典中心首块使用全链路外扩，逐通道等于较大选区的输出', async () => {
  const bounds = { x: 12, y: 7, w: 639, h: 511 }
  assert.deepEqual(reviewCenter(bounds), { x: 203, y: 166, w: 256, h: 192 })
  assert.equal(reviewCenter({ ...bounds, h: 120 }), undefined)
  const source = frame(368, 292)
  const develop = { ...developDefaults, luminance: 70, colorNoise: 85, colorSmoothness: 100,
    blotches: 65, amount: 99, texture: 30, clarity: -20, dehaze: 7, brightDetail: 96 }
  const margin = developMargin(develop)
  const box = { x: 56, y: 50, w: 256, h: 192 }
  const rect = { x: box.x - margin, y: box.y - margin, w: box.w + margin * 2, h: box.h + margin * 2 }
  const edit = { ...blank(), develop }
  const region = await networkInput(source, edit, undefined, rect)
  const whole = renderCpu(source, edit, 0)
  const part = renderCpu(region.input, edit, 0)
  for (let y = 0; y < box.h; y++) {
    const first = 3 * ((box.y + y) * whole.width + box.x)
    const second = 3 * ((margin + y) * part.width + margin)
    assert.deepEqual(part.data.subarray(second, second + box.w * 3), whole.data.subarray(first, first + box.w * 3))
  }
})

test('16 位 worker 在同一推理结果上重做细节和对比，释放后拒绝旧编号', async t => {
  const source = frame(63, 41)
  const replies: { id?: number; pixels?: ImageData; error?: boolean }[] = []
  const worker = {
    onmessage: async (_: { data: unknown }) => {},
    postMessage: (data: typeof replies[number]) => replies.push(data),
  }
  class Pixels {
    width: number
    height: number
    data: Uint8ClampedArray
    constructor(w: number, h: number) {
      this.width = w
      this.height = h
      this.data = new Uint8ClampedArray(w * h * 4)
    }
  }
  Object.assign(globalThis, { self: worker, ImageData: Pixels })
  await import('../../src/engine/precision/noiseReviewWorker.ts')
  const send = async (data: unknown) => {
    await worker.onmessage({ data })
    return replies.pop()
  }
  const { width, height } = source
  await send({ width, height, source: {
    width, height, data: source.data.buffer, format: 'rgb16', byteOrder: 'le',
    transfer: 'linear', blackLevel: 0, whiteLevel: 65535, colorSpace: 'linear-srgb',
    orientation: 1, channels: 3, stride: width * 6,
    variant: { fbdd: 0, recover: false, decoder: 'libraw-native', version: 'test' },
  } })
  const { port1, port2 } = new MessageChannel()
  t.after(() => { port1.close(); port2.close() })
  let runs = 0
  const rect = { x: 4, y: 2, w: 49, h: 33 }
  const neural = frame(rect.w, rect.h)
  port1.onmessage = () => {
    runs++
    port1.postMessage(neural.data)
  }
  const request = { rect, rotation: 1, mirror: true, develop: ai }
  assert.deepEqual(await send({ ...request, id: 1, link: { compact: false, port: port2 } }), { id: 1 })
  let id = 2
  for (const changes of [{}, { luminance: 65, amount: 21 }, { profile: { kind: 'portrait', amount: 84 } } as const]) {
    const develop = { ...ai, ...changes }
    const result = await send({ ...request, id: id++, develop, prepared: 1 })
    const ref = renderCpu(neural, { ...blank(), rotation: request.rotation, mirror: request.mirror, develop: { ...develop, neural: 0 } }, 0)
    const expected = new Pixels(ref.width, ref.height)
    for (let i = 0, j = 0; i < ref.data.length;) {
      for (let c = 0; c < 3; c++) expected.data[j++] = ref.data[i++] / 257
      expected.data[j++] = 255
    }
    assert.deepEqual(result?.pixels, expected)
    assert.ok((await send({ ...request, id: id++, develop: developDefaults }))?.pixels)
  }
  assert.equal(runs, 1)
  await send({ drop: 1 })
  assert.equal((await send({ ...request, id: id++, prepared: 1 }))?.error, true)
})

async function mockReview(MockWorker: unknown, openInput: unknown, retain = () => () => {}) {
  const code = ts.transpileModule(readFileSync(new URL('../../src/engine/precision/noiseReview.ts', import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  })
  const review = {} as typeof import('../../src/engine/precision/noiseReview')
  const run = (_: unknown, task: () => unknown) => task()
  const imports: Record<string, unknown> = {
    '../rasterBudget': { rasters: { retain } },
    '../previewMemory': await import('../../src/engine/previewMemory.ts'),
    './noiseReviewWorker?worker&inline': { default: MockWorker },
    '../develop/settings': await import('../../src/engine/develop/settings.ts'),
    '../fullSize': { fullSize: { run } },
    './input': {
      withPrecisionBudget: (_: unknown, __: unknown, task: (budget: object) => unknown) => task({ cache: false }),
      openInput,
    },
  }
  compileFunction(code.outputText, ['require', 'exports', 'window'])((key: string) => imports[key], review, globalThis)
  return review.reviewSession({ width: 3, height: 2, raw: true, edit: blank() } as import('../../src/core/model.ts').Photo)
}

test('低内存释放非活动 RAW，切换解码取消过期读取且同档共用一个任务', async () => {
  let pinned = 0, reads = 0, cancelled = 0
  class MockWorker {
    onmessage?: (e: object) => void
    postMessage() { this.onmessage?.({ data: { measurement: { y: 0, color: 0 } } }) }
    terminate() {}
  }
  const openInput = async (photo: { edit: { develop: DevelopSettings } }, signal: AbortSignal) => {
    reads++
    if (photo.edit.develop.fbdd === 2) await new Promise((_, reject) => {
      signal.addEventListener('abort', () => { cancelled++; reject(signal.reason) })
    })
    return { source: new Blob() }
  }
  const session = await mockReview(MockWorker, openInput, () => { pinned++; return () => { pinned-- } })
  const signal = new AbortController().signal
  const alternate = { ...developDefaults, fbdd: 1 }
  const initial = session.get(alternate, signal)
  assert.equal(await session.get(alternate, signal), await initial)
  assert.equal(reads, 1)
  await session.get(developDefaults, signal)
  assert.equal(pinned, 2)
  session.settled(alternate)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(pinned, 1)
  const slow = session.get({ ...developDefaults, fbdd: 2 }, signal)
  const rejected = assert.rejects(slow, { name: 'AbortError' })
  await new Promise(resolve => setImmediate(resolve))
  await session.get(alternate, signal)
  await rejected
  assert.equal(cancelled, 1)
  assert.equal(pinned, 1)
  session.close()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(pinned, 0)
})

test('高光保护与 FBDD 并用时，取未处理原片只替换备用解码并保留活动线程', async () => {
  let pinned = 0, peak = 0
  const levels: [boolean, number][] = []
  class MockWorker {
    onmessage?: (e: object) => void
    postMessage() { this.onmessage?.({ data: { measurement: { y: 0, color: 0 } } }) }
    terminate() {}
  }
  const session = await mockReview(MockWorker, async (photo: { edit: { develop: DevelopSettings } }) => {
    const { recover, fbdd } = photo.edit.develop
    levels.push([!!recover, fbdd])
    return { source: new Blob() }
  }, () => {
    peak = Math.max(peak, ++pinned)
    return () => { pinned-- }
  })
  const signal = new AbortController().signal
  const before = { ...developDefaults, recover: true } as const
  const current = { ...before, fbdd: 1, neural: 50 }
  const active = await session.get(current, signal)
  await session.get(before, signal, current)
  const original = await session.get(developDefaults, signal, current)
  assert.equal(await session.get(developDefaults, signal, current), original)
  assert.equal(await session.get(current, signal), active)
  await session.get(before, signal, current)
  assert.equal(await session.get(current, signal), active)
  assert.deepEqual(levels, [[true, 1], [true, 0], [false, 0], [true, 0]])
  assert.equal(peak, 2)
  session.settled(current)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(pinned, 1)
  session.close()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(pinned, 0)
})

for (const end of ['构造失败', '释放超时', '正常归还']) {
  test('降噪窗口借用 RAW 后只归还一次 · ' + end, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] })
    const source = { data: new ArrayBuffer(36) }
    const restored: (typeof source | undefined)[] = []
    let terminated = 0
    class MockWorker {
      onmessage!: (event: object) => void
      original!: typeof source
      constructor() { if (end === '构造失败') throw Error('worker unavailable') }
      postMessage(job: { source: typeof source } | 'release', transfer: ArrayBuffer[]) {
        if (job === 'release') {
          if (end === '正常归还') this.onmessage({ data: { source: this.original } })
          return
        }
        this.original = structuredClone(job.source, { transfer })
        this.onmessage({ data: { measurement: { y: 0, color: 0 } } })
      }
      terminate() { terminated++ }
    }
    const session = await mockReview(MockWorker, async () => ({
      source, restore: (frame?: typeof source) => restored.push(frame),
    }))
    const ready = session.get(developDefaults, new AbortController().signal)
    if (end === '构造失败') {
      await assert.rejects(ready)
      assert.deepEqual(restored, [source])
      return
    }
    await ready
    assert.equal(source.data.byteLength, 0)
    session.close()
    await new Promise(resolve => setImmediate(resolve))
    if (end === '释放超时') assert.equal(restored.length, 0)
    t.mock.timers.tick(5000)
    assert.equal(terminated, 1)
    assert.deepEqual(restored.map(frame => frame?.data.byteLength), [end === '释放超时' ? undefined : 36])
  })
}
