import test from 'node:test'
import assert from 'node:assert/strict'
import {
  comparisonChoices,
  comparisonFeatures,
  replaceSide,
  comparisonBox,
  frameFor,
  trimOutput,
  originalSample,
  renderSample,
  difference,
  viewport,
  ComparisonQueue,
  type ComparisonFeature,
  type Result,
} from '../../src/features/models/compare.ts'
import { pack } from '../../src/engine/masks/raster.ts'
import { installImageData } from '../fixtures/imageData.ts'

installImageData()

const image = (width: number, height: number, sample: (x: number, y: number) => number[]) => {
  const result = new ImageData(width, height)
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) result.data.set(sample(x, y), (y * width + x) * 4)
  return result
}
const pixel = (p: ImageData, x: number, y: number) =>
  Array.from(p.data.subarray(4 * (y * p.width + x), 4 * (y * p.width + x + 1)))
const source = image(8, 5, (x, y) => [100 + x, 80 + y, 40, 255])

test('仅呈现本地可用算法，优先当前方案，内置算法无需模型', () => {
  assert.equal(comparisonFeatures.length, 9)
  const skin = (id: string) => id === 'face' || id === 'smooth' || id === 'abpn'
  assert.deepEqual(comparisonChoices('repair', skin).pair, ['neural', 'classic'])
  assert.deepEqual(comparisonChoices('repair', skin, 'hybrid').pair, ['hybrid', 'classic'])
  assert.deepEqual(comparisonChoices('tone', skin).pair, ['neural', 'classic'])
  assert.deepEqual(comparisonChoices('texture', skin).pair, ['frequency', 'neutral'])
  assert.throws(() => comparisonChoices('repair', (id) => id === 'face'), /至少需要/)
  assert.deepEqual(comparisonChoices('faces', () => true).pair, ['group', 'base'])
  assert.deepEqual(comparisonChoices('pose', () => true).pair, ['heavy', 'lite'])
  const noise = comparisonChoices('noise', (id) => id === 'denoise', 'manual')
  assert.deepEqual(noise.pair, ['manual', 'denoise'])
  const available = comparisonChoices('upscale', (id) => id === 'quick', 'detail')
  assert.deepEqual(available.pair, ['quick', 'bicubic'])
  assert.deepEqual(comparisonChoices('depth', () => true, 'depth').pair, ['depth', 'depth-full'])
  assert.deepEqual(comparisonChoices('cutout', () => true).pair, ['biref', 'matte'])
  assert.deepEqual(comparisonChoices('cutout', () => true, 'biref-lite').pair, ['biref-lite', 'biref'])
  assert.deepEqual(comparisonChoices('cutout', (id) => ['matte', 'segment'].includes(id)).pair, ['matte', 'semantic'])
  assert.throws(() => comparisonChoices('cutout', (id) => id === 'matte'), /至少需要/)
  assert.throws(() => comparisonChoices('noise', () => false), /至少需要/)
  assert.deepEqual(replaceSide(noise.pair, 0, 'drunet'), ['drunet', 'denoise'])
  assert.deepEqual(replaceSide(noise.pair, 1, 'manual'), ['denoise', 'manual'])
  assert.equal(replaceSide(noise.pair, 1, 'denoise'), noise.pair)
  assert.deepEqual(noise.pair, ['manual', 'denoise'])
})

test('局部框在窄图、角落和画面外均整像素对齐，降噪和超清保留同范围上下文', () => {
  for (const feature of ['noise', 'upscale'] as const) {
    const factor = feature === 'upscale' ? 2 : 1
    const edge = feature === 'noise' ? 64 : 40
    for (const [width, height] of [
      [1, 1],
      [11, 230],
      [250, 13],
      [3072, 2048],
      [720, 2400],
    ]) {
      for (const x of [-1, 0, 0.034, 0.5, 0.84, 1, 2])
        for (const y of [-1, 0.12, 0.5, 0.985, 2]) {
          const size = { width, height }
          const box = comparisonBox(size, feature, { x, y })
          const frame = frameFor(size, feature, box)
          const { source, visible } = frame
          assert.equal(frame.factor, factor)
          assert.ok([...Object.values(visible), ...Object.values(source)].every(Number.isSafeInteger))
          assert.ok(
            source.x >= 0 && source.y >= 0 && source.x + source.w <= width && source.y + source.h <= height,
          )
          assert.ok(
            visible.x >= 0 &&
              visible.y >= 0 &&
              visible.x + visible.w <= source.w * factor &&
              visible.y + visible.h <= source.h * factor,
          )
          assert.equal(visible.x / factor + source.x, box.x)
          assert.equal(visible.y / factor + source.y, box.y)
          assert.equal(visible.w, box.w * factor)
          assert.equal(visible.h, box.h * factor)
          assert.equal(visible.x / factor, Math.min(box.x, edge))
          assert.equal(visible.y / factor, Math.min(box.y, edge))
          assert.equal(
            source.w * factor - visible.w - visible.x,
            factor * Math.min(width - box.x - box.w, edge),
          )
          assert.equal(
            source.h * factor - visible.h - visible.y,
            factor * Math.min(height - box.y - box.h, edge),
          )
        }
    }
  }
  assert.throws(() => comparisonBox({ width: 0, height: 32 }, 'upscale'))
})

test('人脸、姿态与修肤对比使用相同的定位画幅', () => {
  const size = { width: 2048, height: 3072 }
  for (const feature of ['faces', 'pose', 'repair', 'texture', 'tone'] as const)
    assert.deepEqual(frameFor(size, feature, comparisonBox(size, feature)).size, { width: 1067, height: 1600 })
})

test('深度和抠图始终用同一完整构图，限制预览边长', () => {
  for (const feature of ['depth', 'cutout'] as ComparisonFeature[]) {
    const size = { width: 2048, height: 3072 }
    const box = comparisonBox(size, feature, { x: 1, y: 0 })
    assert.deepEqual(box, { x: 0, y: 0, w: 2048, h: 3072 })
    const frame = frameFor(size, feature, box)
    assert.deepEqual(frame.source, box)
    assert.deepEqual(frame.size, { width: 1024, height: 1536 })
    assert.deepEqual(frame.visible, { x: 0, y: 0, w: 1024, h: 1536 })
    assert.deepEqual(frameFor(source, feature, comparisonBox(source, feature)).size, { width: 8, height: 5 })
  }
})

test('模型返回后裁掉上下文，超清保留严格 2 倍的同一位置，并拒绝错误尺寸', () => {
  for (const feature of ['noise', 'upscale'] as const) {
    const size = { width: 800, height: 520 }
    const box = { x: 20, y: 201, w: 37, h: 17 }
    const frame = frameFor(size, feature, box)
    const input = image(frame.size.width, frame.size.height, (x, y) => [x, y, 123, 255])
    const clean = originalSample(input, frame)
    assert.deepEqual([clean.width, clean.height], [box.w, box.h])
    assert.deepEqual(pixel(clean, 0, 0), [box.x - frame.source.x, box.y - frame.source.y, 123, 255])
    const pixels = image(frame.size.width * frame.factor, frame.size.height * frame.factor, (x, y) => [
      x,
      y,
      30,
      255,
    ])
    const out = trimOutput(pixels, frame)
    assert.equal(out.width, box.w * frame.factor)
    assert.equal(out.height, box.h * frame.factor)
    assert.deepEqual(pixel(out, 0, 0), [frame.visible.x, frame.visible.y, 30, 255])
    assert.deepEqual(
      pixel(out, out.width - 1, out.height - 1),
      pixel(pixels, frame.visible.x + out.width - 1, frame.visible.y + out.height - 1),
    )
    assert.throws(() => trimOutput(source, frame), /尺寸/)
  }
})

test('同一背景、同一灯位切换仅重绘显示数据，抠图和深度值不被覆盖', () => {
  const original = source.data.slice()
  const map = pack(2, 1, 1, new Uint8Array([0, 255]))
  const other = pack(2, 1, 1, new Uint8Array([255, 0]))
  const dark = renderSample(source, map, 'dark')
  const light = renderSample(source, map, 'light')
  assert.deepEqual(pixel(dark, 0, 0), [32, 33, 38, 255])
  assert.deepEqual(pixel(light, 0, 0), [238, 239, 242, 255])
  assert.deepEqual(pixel(dark, 7, 3), pixel(source, 7, 3))
  assert.deepEqual(pixel(light, 7, 3), pixel(source, 7, 3))
  const mask = renderSample(source, map, 'mask')
  assert.deepEqual(pixel(mask, 0, 2), [0, 0, 0, 255])
  assert.deepEqual(pixel(mask, 7, 2), [255, 255, 255, 255])
  assert.deepEqual(renderSample(source, map, 'depth').data, mask.data)
  const lit = renderSample(source, map, 'lighting')
  assert.notDeepEqual(lit.data, source.data)
  assert.notDeepEqual(lit.data, renderSample(source, other, 'lighting').data)
  assert.deepEqual(renderSample(source, map, 'lighting').data, lit.data)
  assert.equal(renderSample(source, source, 'pixels'), source)
  assert.deepEqual(source.data, original)
  assert.throws(() => renderSample(source, pack(2, 1, 2, new Uint8Array(4)), 'mask'), /单通道/)
})

test('差异图按绝对值放大，统计仍在原始范围，忽略隐藏 RGB', () => {
  const a = image(
    3,
    1,
    (x) =>
      [
        [70, 25, 99, 255],
        [10, 11, 12, 85],
        [0, 0, 0, 0],
      ][x],
  )
  const b = image(
    3,
    1,
    (x) =>
      [
        [73, 26, 97, 255],
        [10, 11, 12, 85],
        [255, 255, 255, 0],
      ][x],
  )
  const diff = difference(a, b, 32)
  assert.deepEqual(pixel(diff.image, 0, 0), [96, 32, 64, 255])
  assert.deepEqual(pixel(diff.image, 2, 0), [0, 0, 0, 0])
  assert.equal(diff.peak, 3)
  assert.equal(diff.mean, 1.5)
  assert.equal(difference(b, a, 8).mean, 1.5)
  assert.equal(difference(a, a, 8).mean, 0)
  const blank = new ImageData(2, 1)
  assert.equal(difference(blank, blank, 32).mean, null)
  assert.throws(() => difference(a, blank, 32), /不一致/)
})

test('物理像素 100% 和 200% 对齐 DPI，拖动到边缘无空白，适合窗口保持比例', () => {
  const size = { width: 1800, height: 900 }
  const available = { width: 600, height: 500 }
  const fit = viewport(size, available, 1.5, 0, { x: 0.9, y: 0.1 })
  assert.deepEqual([fit.w, fit.h, fit.x, fit.y], [600, 300, 0, 0])
  for (const zoom of [1, 2, 4]) {
    const v = viewport(size, available, 1.5, zoom, { x: 1, y: 0 })
    assert.equal(v.w, 1200 * zoom)
    assert.equal(v.h, 600 * zoom)
    assert.equal(v.x + v.width, v.w)
    assert.equal(v.y, 0)
    const back = viewport(size, available, 1.5, zoom, v.center)
    assert.deepEqual(back, v)
  }
})

test('同一张脸只定位一次，复核摘要随方案保持，未找到人脸不执行任何修图', async () => {
  const queue = new ComparisonQueue()
  const cache = new Map<string, Result>()
  let prepared = 0
  const prepare = async () => {
    prepared++
  }
  const compute = async (id: string) => ({ image: source, summary: id + ' 65' })
  await queue.run(['classic', 'neural'], cache, compute, () => {}, prepare)
  await queue.run(['neural', 'hybrid'], cache, compute, () => {}, prepare)
  assert.equal(prepared, 1)
  const result = cache.get('neural')!
  assert.ok('sample' in result && result.sample === source && result.summary === 'neural 65')
  cache.clear()
  await queue.run(
    ['classic', 'neural'],
    cache,
    async () => assert.fail('不应执行'),
    () => {},
    async () => {
      throw Error('未定位到人脸')
    },
  )
  assert.deepEqual([...cache.values()], [{ error: '未定位到人脸' }, { error: '未定位到人脸' }])
})

test('人脸定位期间关窗，迟到的结果不会留到下一次比较', async () => {
  const queue = new ComparisonQueue()
  const cache = new Map<string, Result>()
  let release!: () => void
  const waiting = new Promise<void>((ok) => {
    release = ok
  })
  const job = queue.run(
    ['classic', 'neural'],
    cache,
    async () => assert.fail('不应计算'),
    () => assert.fail('不应显示'),
    () => waiting,
  )
  await Promise.resolve()
  queue.cancel()
  release()
  await job
  assert.equal(cache.size, 0)
})

test('同一选区复用已完成结果，替换一侧时只运行新算法，失败不遮挡另一侧', async () => {
  const queue = new ComparisonQueue()
  const cache = new Map<string, Result>()
  const calls: string[] = []
  const compute = async (id: string) => {
    calls.push(id)
    if (id === 'bad') throw Error('没有人物')
    return source
  }
  await queue.run(['one', 'two'], cache, compute, () => {})
  await queue.run(['two', 'one'], cache, compute, () => {})
  await queue.run(['bad', 'one'], cache, compute, () => {})
  assert.deepEqual(calls, ['one', 'two', 'bad'])
  assert.deepEqual(cache.get('bad'), { error: '没有人物' })
  const first = cache.get('one')!
  assert.ok('sample' in first && first.sample === source && first.ms >= 0)
})

test('切换选区或关闭后，未响应取消的旧模型也无法写入结果，新旧推理串行', async () => {
  const queue = new ComparisonQueue()
  const old = new Map<string, Result>(),
    fresh = new Map<string, Result>()
  const events: string[] = []
  let release!: () => void
  const waiting = new Promise<void>((resolve) => {
    release = resolve
  })
  let signal: AbortSignal | undefined
  const job = queue.run(
    ['old', 'ignored'],
    old,
    async (id, s) => {
      signal = s
      events.push(id)
      await waiting
      events.push('old-done')
      return source
    },
    (id) => events.push('pending-' + id),
  )
  await Promise.resolve()
  const next = queue.run(
    ['new', 'next'],
    fresh,
    async (id) => {
      events.push(id)
      return source
    },
    () => {},
  )
  assert.equal(signal?.aborted, true)
  assert.deepEqual(events, ['pending-old', 'old'])
  release()
  await Promise.all([job, next])
  assert.equal(old.size, 0)
  assert.deepEqual(events, ['pending-old', 'old', 'old-done', 'new', 'next'])
  assert.equal(fresh.size, 2)
  const closed = queue.run(
    ['three', 'four'],
    fresh,
    async () => source,
    () => assert.fail('关闭后出现结果'),
  )
  queue.cancel()
  await closed
  assert.equal(fresh.size, 2)
})
