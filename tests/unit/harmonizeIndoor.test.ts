import assert from 'node:assert/strict'
import test from 'node:test'
import { blank, type Photo } from '../../src/core/model.ts'
import { defaults as settings, processImage } from '../../src/engine/imaging.ts'
import { propose, defaults } from '../../src/engine/harmonize/index.ts'
import { meter } from '../../src/engine/harmonize/meter.ts'
import { preserveTexture } from '../../src/engine/harmonize/protection.ts'
import { planBatch, type Reading } from '../../src/engine/harmonize/batch.ts'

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

function frame(color: (x: number, y: number) => number[]) {
  const image = new ImageData(320, 180)
  for (let y = 0; y < 180; y++)
    for (let x = 0; x < 320; x++) {
      const [r, g, b, a = 255] = color(x, y)
      image.data.set([r, g, b, a], 4 * (x + y * 320))
    }
  return image
}
const gray = (v: number) => [v, v, v]
const folds = (level: number) =>
  frame((x, y) =>
    x > 266 && x < 314 && y > 60 && y < 110 ? gray(x % 6 < 3 ? 228 : 244) : gray(level + (x % 16) * 2),
  )
const pixel = (img: ImageData, x: number, y = 80) => img.data[4 * (y * 320 + x)]
const difference = (a: ImageData, b: ImageData) =>
  a.data.reduce((s, x, i) => s + Math.abs(b.data[i] - x), 0) / (a.width * a.height * 3)

test('深色背景里不足 5% 的白衣纹理不因整体提亮被抹平，阴影仍改善', () => {
  const raw = folds(63),
    ref = folds(134)
  const src = meter(raw),
    reference = meter(ref)
  assert.deepEqual(src.profile?.texture, [244, 244, 244])
  function render(texture: boolean) {
    const plan = propose(blank(), src, reference, { ...defaults, strength: 100, texture })
    return { plan, image: processImage(raw, plan.edit.values) }
  }
  const safe = render(true),
    naive = render(false)
  assert.ok(safe.plan.notes.some((note) => note.includes('保留白衣')))
  assert.ok(pixel(safe.image, 100) > pixel(raw, 100))
  assert.equal(pixel(naive.image, 274) - pixel(naive.image, 270), 0)
  assert.ok(pixel(safe.image, 274) - pixel(safe.image, 270) >= 13)
  assert.equal(pixel(raw, 274) - pixel(raw, 270), 16)
})

test('高亮轮廓、透明遮挡与低反差纯色背景不当作衣料纹理', () => {
  const contour = frame((x) => gray(x > 310 ? 245 : 52))
  const covered = frame((x, y) => (x < 245 ? gray(51) : [...gray(y % 2 ? 219 : 235), 0]))
  assert.equal(meter(contour).profile?.texture, undefined)
  assert.equal(meter(covered).profile?.texture, undefined)
  assert.equal(meter(frame((x) => gray(140 + Math.floor(x / 4)))).profile?.texture, undefined)
  const correction = preserveTexture([247, 212, 180], 0, -26, 8)
  assert.equal(correction.guarded, false)
  assert.deepEqual([correction.temp, correction.tint], [-26, 8])
  const risky = preserveTexture([247, 212, 180], 0, 26, 8)
  assert.ok(risky.guarded && risky.temp > 0 && risky.temp < 26)
})

test('两侧灯光冷暖相反时跳过全图白平衡，单一暖光仍照常纠正', () => {
  const neutral = frame((x) => gray(40 + (x * 168) / 320))
  const light = processImage(neutral, { ...settings, temp: 35, tint: 9 })
  const cool = processImage(neutral, { ...settings, temp: -38, tint: -9 })
  const split = frame((x, y) => {
    const i = 4 * (y * 320 + x)
    return [...(x >= 207 ? cool : light).data.subarray(i, i + 3)]
  })
  const target = meter(neutral)
  const plan = propose(blank(), meter(split), target)
  assert.ok(plan.review)
  assert.ok(plan.notes.some((note) => note.includes('方向相反')))
  assert.equal(plan.edit.values.temp, 0)
  assert.equal(plan.edit.values.tint, 0)
  const paired = propose(blank(), meter(light), target)
  assert.equal(paired.review, false)
  assert.ok(paired.edit.values.temp <= -14)
})

test('红色布景、白衣与面部混合场景的欠曝和闪光过曝校正，单通道剪切仍使用面部测光', () => {
  const clean = frame((x, y) => {
    if (Math.hypot(x - 140, y - 66) < 29) return [189, 144, 120]
    if (x >= 78 && x < 205 && y > 85) return [(x % 10) + 217, (x % 10) + 217, (x % 10) + 219]
    if (x >= 210 && x < 249 && y > 52) return gray((x % 9) + 40)
    return [177 + (x % 21), 17 + (y % 12), 31 + (y % 15)]
  })
  const faces = [{ x: 140 / 320, y: 66 / 180, size: 58 / 320 }]
  const reference = meter(clean, faces)
  for (const changes of [
    { exposure: -0.6, temp: 24, tint: 15 },
    { exposure: 0.82, temp: 38, tint: 20 },
  ]) {
    const edit = { ...blank(), values: { ...settings, ...changes } }
    const before = processImage(clean, edit.values)
    const src = meter(before, faces)
    assert.ok(src.skin?.face)
    const plan = propose(edit, src, reference, { ...defaults, strength: 100 })
    const after = processImage(clean, plan.edit.values)
    assert.match(plan.basis, /面部/)
    assert.ok(difference(clean, after) < difference(clean, before) * 0.56)
    if (changes.exposure > 0) {
      assert.ok(plan.review && plan.edit.values.exposure < changes.exposure)
      assert.ok(plan.notes.some((note) => note.includes('过曝')))
    }
  }
})

test('逐张独立强度可以归零，不覆盖其他照片；待复核计数仅含所选异常目标', () => {
  const make = (id: string): Photo => ({
    id,
    name: id,
    edit: blank(),
    width: 320,
    height: 180,
    exported: false,
    stars: 0,
    flag: false,
    thumb: '',
  })
  const photos = ['ref', 'a', 'b', 'c'].map(make)
  const neutral = frame((x) => gray(40 + (x * 168) / 320))
  const reading = meter(processImage(neutral, { ...settings, exposure: -0.5 }))
  const lowKey = meter(frame((x, y) => gray(x < 148 ? 6 : 60 + (y % 9))))
  const readings = new Map<string, Reading>([
    ['ref', { meter: meter(neutral) }],
    ['a', { meter: reading }],
    ['b', { meter: reading }],
    ['c', { meter: lowKey }],
  ])
  const overrides = new Map([
    ['a', 0],
    ['b', 30],
  ])
  const batch = planBatch(photos, 'ref', readings, new Set(), defaults, overrides)
  assert.deepEqual(batch.review, ['c'])
  assert.ok(batch.ready)
  assert.equal(batch.rows.get('a')?.individual, 0)
  assert.ok(!batch.items.some((row) => row.id === 'a'))
  const b = batch.items.find((row) => row.id === 'b')!
  assert.ok(Math.abs(b.edit.values.exposure - 0.15) < 0.03)
  assert.deepEqual(planBatch(photos, 'ref', readings, new Set(['c']), defaults, overrides).review, [])
  assert.ok(photos.every((photo) => photo.edit.values.exposure === 0))
})
