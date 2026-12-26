import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { PNG } from 'pngjs'
import { blank, patchValues, type Photo } from '../../src/core/model.ts'
import { processImage, defaults as base, type Adjustments } from '../../src/engine/imaging.ts'
import { meter, burst, type Meter } from '../../src/engine/harmonize/meter.ts'
import { propose, defaults } from '../../src/engine/harmonize/index.ts'
import { frameQueue, planBatch, type Reading } from '../../src/engine/harmonize/batch.ts'

class Frame {
  width: number
  height: number
  data: Uint8ClampedArray
  constructor(width: number, height: number) {
    this.width = width
    this.height = height
    this.data = new Uint8ClampedArray(width * height * 4)
  }
}
Object.assign(globalThis, { ImageData: Frame })
function chart(pixel: (x: number, y: number, v: number) => number[] = (x, y, v) => [v, v, v]) {
  const image = new ImageData(240, 160)
  for (let y = 0; y < image.height; y++)
    for (let x = 0; x < image.width; x++) {
      const color = pixel(x, y, 40 + (x * 168) / image.width)
      image.data.set([color[0], color[1], color[2], color[3] ?? 255], (x + y * image.width) * 4)
    }
  return image
}
function diff(a: ImageData, b: ImageData) {
  let d = 0
  for (let i = 0; i < a.data.length; i++) d += Math.abs(a.data[i] - b.data[i])
  return d / (a.width * a.height * 3)
}
function compare(image: ImageData, settings: Partial<Adjustments>) {
  const target = { ...blank(), values: { ...base, ...settings } }
  const shifted = processImage(image, target.values)
  const plan = propose(target, meter(shifted), meter(image))
  const after = processImage(image, plan.edit.values)
  return { before: diff(image, shifted), after: diff(image, after), plan }
}

test('曝光、暖调和冷调偏移按每张照片实际像素估算，保留原图和手动设定', () => {
  const raw = chart()
  const original = raw.data.slice()
  for (const params of [
    { exposure: -0.7 },
    { exposure: 0.4 },
    { temp: 22, tint: -10 },
    { temp: -28, tint: 15 },
    { exposure: -0.6, temp: -22, tint: 12 },
  ]) {
    const { before, after, plan } = compare(raw, params)
    assert.ok(after < before * 0.38, JSON.stringify({ params, before, after }))
    assert.deepEqual(plan.edit.manual, [])
    assert.ok(plan.fields.every((k) => ['exposure', 'temp', 'tint'].includes(k)))
  }
  assert.deepEqual(raw.data, original)
})

test('内置照片同一构图的曝光、白平衡、影调、色彩误差分别降低', () => {
  const photo = PNG.sync.read(readFileSync(new URL('../../src/assets/summer.png', import.meta.url)))
  const image = new ImageData(photo.width, photo.height)
  image.data.set(photo.data)
  for (const params of [
    { exposure: -0.75 },
    { temp: 22, tint: -10 },
    { temp: -28, tint: 15 },
    { exposure: -0.65, temp: 22, tint: 24 },
    { contrast: -20 },
    { vibrance: 25 },
  ]) {
    const { before, after } = compare(image, params)
    assert.ok(after < before * 0.9, JSON.stringify({ params, before, after }))
  }
})

test('构图相近的连续拍摄可抵抗重复墙色偏差，构图不同则回到独立统计', () => {
  const pink = chart((x, y, v) => (y < 95 ? [v + 18, v - 10, v - 10] : [v, v, v]))
  const cool = processImage(pink, { ...base, temp: -24 })
  const reference = meter(pink)
  const photo = meter(cool)
  assert.ok(burst(reference, photo)?.uniform)
  const corrected = compare(pink, { temp: -24 })
  assert.ok(corrected.after < corrected.before * 0.4)
  const reflected = meter(chart((x, y, v) => [250 - v, 250 - v, 250 - v]))
  assert.equal(burst(reflected, reference), undefined)
  const suggestion = propose(blank(), meter(chart((x, y, v) => [v * 0.7, v * 0.7, v * 0.7])), reflected)
  assert.ok(suggestion.edit.values.exposure > 0)
})

test('白平衡不以饱和红背景作中性参考，暗部透出的隐藏 RGB 不参加统计', () => {
  const red = chart((x, y, v) => [242, 20 + v * 0.1, 26])
  const picture = meter(red)
  assert.equal(picture.white, undefined)
  const plan = propose(blank(), picture, meter(chart()))
  assert.equal(plan.edit.values.temp, 0)
  assert.equal(plan.edit.values.tint, 0)
  assert.ok(plan.notes.some((note) => note.includes('中性色')))
  const left = chart((x, y, v) => (x < 120 ? [255, 0, 30, 0] : [v, v, v]))
  const right = chart((x, y, v) => (x < 120 ? [0, 255, 0, 0] : [v, v, v]))
  assert.deepEqual(meter(left), meter(right))
  assert.throws(() => meter(chart(() => [255, 255, 255])), /明暗/)
  assert.throws(() => meter(chart(() => [63, 85, 190, 0])), /明暗/)
  assert.throws(() => meter({ ...left, width: 16 } as ImageData), /无效/)
})

test('高光保护限制曝光增量，肤色保护降低明暗背景变化对同一张脸的影响', () => {
  const highlights = chart((x, y) => (x > 175 ? [251, 250, 248] : [35, 35, 35]))
  const dark = meter(highlights)
  const proposal = propose(blank(), dark, meter(chart(() => [204, 204, 204])), { ...defaults, strength: 100 })
  assert.ok(proposal.edit.values.exposure <= 0.13)
  assert.ok(proposal.notes.some((note) => note.includes('高光')))
  const portrait = (gray: number) =>
    meter(
      chart((x, y) => (Math.hypot(x - 120, y - 80) < 36 ? [173, 128, 107] : [gray, gray, gray])),
      [{ x: 0.5, y: 0.5, size: 0.3 }],
    )
  const target = portrait(49),
    reference = portrait(165)
  assert.ok(target.skin?.face && reference.skin?.face)
  const safe = propose(blank(), target, reference)
  const unprotected = propose(blank(), target, reference, { ...defaults, skin: false })
  assert.ok(safe.edit.values.exposure < unprotected.edit.values.exposure * 0.4)
})

test('保留手调保护曾经归零的字段，取消保护只改勾选项，不挪用参考图坐标', () => {
  const anchor = meter(chart())
  const test = meter(processImage(chart(), { ...base, exposure: -0.55, temp: 24, tint: 12 }))
  const original = patchValues(patchValues(blank(), { exposure: 0.25, temp: -4, grain: 6 }), { exposure: 0 })
  original.spots = [{ x: 0.7, y: 0.4, r: 0.08 }]
  original.crop = { x: 0.1, y: 0.1, w: 0.8, h: 0.7 }
  const baseline = structuredClone(original)
  const plan = propose(original, test, anchor)
  assert.equal(plan.edit.values.exposure, 0)
  assert.equal(plan.edit.values.temp, -4)
  assert.equal(plan.edit.values.grain, 6)
  assert.ok(plan.edit.values.tint < 0)
  assert.deepEqual(plan.protected, ['exposure', 'temp'])
  assert.deepEqual(plan.edit.manual, original.manual)
  const unlocked = propose(original, test, anchor, {
    ...defaults,
    protect: false,
    balance: false,
    tone: false,
    color: false,
  })
  assert.deepEqual(unlocked.fields, ['exposure'])
  assert.ok(unlocked.edit.values.exposure > 0)
  assert.equal(unlocked.edit.values.temp, -4)
  assert.equal(unlocked.edit.spots, original.spots)
  assert.equal(unlocked.edit.crop, original.crop)
  assert.equal(unlocked.edit.manual.includes('exposure'), false)
  assert.ok(unlocked.edit.manual.includes('temp'))
  assert.deepEqual(original, baseline)
  assert.equal(propose(original, test, test).edit, original)
  assert.equal(propose(original, test, anchor, { ...defaults, strength: 0 }).edit, original)
  assert.equal(
    propose(original, test, anchor, { ...defaults, light: false, balance: false, color: false, tone: false })
      .edit,
    original,
  )
})

test('限制滑杆上下界，百分比按目标原始数值插值，忽略无效强度', () => {
  const a = meter(chart())
  const b = meter(processImage(chart(), { ...base, exposure: -0.7, temp: 20 }))
  const edit = { ...blank(), values: { ...base, exposure: 4.95, temp: -97 } }
  const max = propose(edit, b, a, { ...defaults, strength: 100 })
  assert.equal(max.edit.values.exposure, 5)
  assert.equal(max.edit.values.temp, -100)
  assert.equal(propose(edit, b, a, { ...defaults, strength: NaN }).edit, edit)
  const start = { ...blank(), values: { ...base, exposure: -0.3 } }
  const full = propose(start, b, a, { ...defaults, strength: 100 })
  const half = propose(start, b, a, { ...defaults, strength: 50 })
  assert.ok(
    Math.abs((full.edit.values.exposure + start.values.exposure) / 2 - half.edit.values.exposure) < 0.01,
  )
})

const photo = (id: string): Photo => ({
  id,
  name: id,
  thumb: '',
  height: 160,
  width: 240,
  stars: 0,
  flag: false,
  exported: false,
  edit: blank(),
})
const values = (v: number): Meter => ({ middle: v, low: v - 20, high: v + 20, bright: v + 35 })
test('批次排除参考图、取消选择、错误和无变化目标，未分析行阻止误提交', () => {
  const ids = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'second']
  const photos = ids.map(photo)
  const rows = new Map<string, Reading>([
    ['first', { meter: values(140) }],
    ['second', { meter: values(98) }],
    ['third', { error: '无法解码' }],
    ['fourth', { meter: values(140) }],
    ['fifth', { meter: values(190) }],
  ])
  const exclude = new Set(['fifth'])
  const pending = planBatch(photos, 'first', rows, exclude, defaults)
  assert.equal(pending.ready, false)
  assert.equal(pending.pending, 1)
  assert.equal(pending.skipped, 1)
  assert.equal(pending.unchanged, 1)
  assert.equal(pending.included, 4)
  exclude.add('sixth')
  const ready = planBatch(photos, 'first', rows, exclude, defaults)
  assert.equal(ready.ready, true)
  assert.deepEqual(
    ready.items.map((e) => e.id),
    ['second'],
  )
  assert.ok(ready.items[0].edit.values.exposure > 0)
  const swapped = planBatch(photos, 'second', rows, exclude, defaults)
  assert.deepEqual(
    swapped.items.map((e) => e.id),
    ['first', 'fourth'],
  )
  assert.ok(swapped.items.every((e) => e.edit.values.exposure < 0))
  const failed = planBatch(photos, 'third', rows, exclude, defaults)
  assert.deepEqual(failed.items, [])
  assert.equal(failed.ready, false)
  assert.ok(photos.every((p) => p.edit.values.exposure === 0))
})

test('串行读取、共用重复请求、超出缓存时释放早期帧，单张失败不会中断后续', async () => {
  const order: string[] = []
  const queue = frameQueue(async (p) => {
    order.push('start ' + p.id)
    if (p.id === 'bad') throw Error('无法读取')
    await Promise.resolve()
    order.push('end ' + p.id)
    return p
  }, 2)
  const a = photo('a'),
    b = photo('b'),
    c = photo('c')
  const first = queue.get(a)
  const second = queue.get(b)
  const same = queue.get(a)
  assert.equal(same, first)
  await Promise.all([first, second, same])
  assert.deepEqual(order, ['start a', 'end a', 'start b', 'end b'])
  assert.equal(await queue.get(a), a)
  await assert.rejects(queue.get(photo('bad')), /无法读取/)
  await queue.get(c)
  await queue.get(a)
  await queue.get(b)
  assert.deepEqual(order.slice(4), ['start bad', 'start c', 'end c', 'start b', 'end b'])
  queue.close()
})

test('取消时丢弃正在解码的结果和队列中尚未开始的照片', async () => {
  let release!: () => void
  const pending = new Promise<void>((ok) => {
    release = ok
  })
  const seen: string[] = []
  const queue = frameQueue(async (p) => {
    seen.push(p.id)
    await pending
    return p
  })
  const first = queue.get(photo('a')),
    second = queue.get(photo('b'))
  await Promise.resolve()
  queue.close()
  release()
  await assert.rejects(first, { name: 'AbortError' })
  await assert.rejects(second, { name: 'AbortError' })
  await assert.rejects(queue.get(photo('c')), { name: 'AbortError' })
  assert.deepEqual(seen, ['a'])
})
