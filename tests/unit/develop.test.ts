import { strict as assert } from 'node:assert'
import test from 'node:test'
import { createRequire } from 'node:module'
import {
  developDefaults,
  hasDevelop,
  validDevelop,
  scaledDevelop,
  cameraLabel,
} from '../../src/engine/develop/settings.ts'
import { developCpu } from '../../src/engine/develop/noise.ts'
import { autoNoise, classicNoise, estimateNoise, sampleBalance } from '../../src/engine/develop/meter.ts'
import { depthSize } from '../../src/engine/depth/size.ts'
import { cubicRows } from '../../src/engine/bicubic.ts'
const require = createRequire(import.meta.url)
const { depthInput, normalizeDepth, estimate } = require('../../desktop/ai/depth.cjs')
const { upscale } = require('../../desktop/ai/detail/index.cjs')
globalThis.ImageData = class {
  data: Uint8ClampedArray
  width: number
  height: number
  constructor(w: number, h: number) {
    this.width = w
    this.height = h
    this.data = new Uint8ClampedArray(w * h * 4)
  }
} as typeof ImageData
function pattern(w = 96, h = 46) {
  const image = new ImageData(w, h)
  let s = 894
  for (let i = 0; i < image.data.length; i += 4) {
    const base = (i / 4) % w < w / 2 ? 68 : 186
    for (let k = 0; k < 3; k++)
      image.data[i + k] = base + (((s = Math.imul(1664525, s) + 1013904223) >>> 27) - 16)
    image.data[i + 3] = 255
  }
  return image
}

test('manual denoise separates luma and chroma while preserving contrast, source and hidden colors', () => {
  const src = pattern()
  const before = src.data.slice()
  assert.equal(developCpu(src, developDefaults), src)
  const stats = estimateNoise(src)
  const iso100 = autoNoise(src, developDefaults, 100)
  const iso3200 = autoNoise(src, developDefaults, 3200)
  assert.ok(iso3200.luminance > iso100.luminance)
  assert.ok(iso3200.colorNoise > iso100.colorNoise)
  const out = developCpu(src, iso3200)
  assert.deepEqual(src.data, before)
  const after = estimateNoise(out)
  assert.ok(after.y < stats.y * 0.6 && after.color < stats.color * 0.6)
  const center = (23 * 96 + 48) * 4
  assert.ok(out.data[center] - out.data[center - 4] > 94)
  const lum = developCpu(src, { ...iso3200, colorNoise: 0 })
  const rgb = developCpu(src, { ...iso3200, luminance: 0 })
  for (let i = 0; i < src.data.length; i += 4) {
    const delta = (a: ImageData, k: number) => a.data[i + k] - src.data[i + k]
    assert.equal(delta(lum, 0), delta(lum, 1))
    assert.ok(Math.abs(0.299 * delta(rgb, 0) + 0.587 * delta(rgb, 1) + 0.114 * delta(rgb, 2)) <= 0.51)
  }
  src.data[7] = 0
  const a = developCpu(src, iso3200)
  src.data.set([255, 0, 255], 4)
  const b = developCpu(src, iso3200)
  assert.deepEqual(a.data.slice(8), b.data.slice(8))
  assert.deepEqual(b.data.slice(4, 8), src.data.slice(4, 8))
  assert.equal(estimateNoise(new ImageData(1, 1)).y, 0)
})
test('neutral balance rejects clipped points and moves temperature and tint in opposite directions to the cast', () => {
  const patch = new ImageData(1, 1)
  assert.throws(() => sampleBalance(patch))
  patch.data.set([255, 255, 255, 255])
  assert.throws(() => sampleBalance(patch))
  patch.data.set([90, 90, 90, 255])
  assert.deepEqual(sampleBalance(patch), { temp: 0, tint: 0 })
  patch.data.set([165, 130, 100, 255])
  assert.ok(sampleBalance(patch).temp < 0)
  patch.data.set([100, 175, 100, 255])
  assert.equal(sampleBalance(patch).tint, 100)
  assert.equal(
    cameraLabel({ iso: 1600, shutter: 0.005, focalLength: 85, aperture: 2.8 }),
    'ISO 1600　85 mm　ƒ/2.8　1/200 s',
  )
})
test('micro controls and edge mask operate independently, explicit defaults and clipping are reversible', () => {
  const input = pattern()
  for (const key of ['texture', 'amount', 'clarity', 'dehaze', 'luminance', 'colorNoise']) {
    const options = { ...developDefaults, [key]: 45 }
    assert.ok(validDevelop(options))
    assert.ok(hasDevelop(options))
    assert.notDeepEqual(developCpu(input, options).data, input.data)
  }
  const mask = developCpu(input, { ...developDefaults, masking: 80 }, true)
  assert.ok(mask.data.some((n) => n === 0))
  for (let i = 0; i < mask.data.length; i += 4) {
    assert.equal(mask.data[i], mask.data[i + 1])
    assert.equal(mask.data[i], mask.data[i + 2])
    assert.equal(mask.data[i + 3], input.data[i + 3])
  }
  const settings = {
    ...developDefaults,
    fbdd: 1,
    model: 'drunet' as const,
    neural: 60,
    amount: 150,
    masking: 90,
    radius: 2.4,
    clarity: -30,
  }
  assert.deepEqual(scaledDevelop(settings, 50), { ...settings, neural: 30, amount: 75, clarity: -15 })
  assert.deepEqual(classicNoise(input, settings), autoNoise(input, { ...settings, neural: 0 }))
  assert.equal(classicNoise(input, { ...settings, luminance: 12 }).luminance, 12)
  assert.ok(validDevelop(settings))
  for (const bad of [
    { radius: 2.42 },
    { model: 'a' },
    { fbdd: -1 },
    { neural: NaN },
    { clarity: -101 },
    { amount: 151 },
    { grain: 4 },
  ]) {
    assert.ok(!validDevelop({ ...settings, ...bad }))
  }
})
test('depth input keeps RGB planes aligned and transparent pixels neutral, normalization ignores extreme specks', async () => {
  assert.deepEqual(depthSize(120, 10000), { width: 56, height: 518 })
  assert.deepEqual(depthSize(3000, 2000), { width: 518, height: 350 })
  assert.throws(() => depthSize(0, 10))
  const n = 56 * 70
  const bytes = new Uint8ClampedArray(n * 4)
  bytes.set([255, 128, 0, 255, 255, 255, 255, 0])
  const input = depthInput(bytes, 56, 70)
  assert.equal(input.length, 3 * n)
  assert.equal(input[1], 0)
  assert.ok(input[0] > 2 && input[n] > 0 && input[n] < 0.5 && input[2 * n] < -1)
  assert.throws(() => depthInput(bytes, 55, 70))
  assert.ok(normalizeDepth(new Float32Array(n).fill(0.02), n).every((v: number) => v === 128))
  assert.throws(() => normalizeDepth(Float32Array.of(1, NaN), 2))
  const z = Float32Array.from({ length: n }, (_, i) => (i === n - 1 ? 100000 : i))
  const depth = normalizeDepth(z, n)
  assert.ok(depth[n - 2] > 250 && depth[n >> 1] >= 126 && depth[n >> 1] <= 130)
  const call = (dims: number[]) =>
    estimate({
      rgba: bytes,
      width: 56,
      height: 70,
      session: { run: async () => ({ predicted_depth: { dims, data: z } }) },
      tensor: (data: unknown) => data,
    })
  assert.deepEqual((await call([1, 70, 56])).depth, depth)
  await assert.rejects(call([1, 1, 70, 56]))
})
test('classical enlargement matches the neural baseline on opaque images, preserves fractional alpha and row boundaries', async () => {
  for (const [w, h] of [
    [1, 1],
    [107, 83],
    [27, 147],
  ]) {
    const src = pattern(w, h)
    const expected = await upscale({ width: w, height: h, rgba: src.data, strength: 0 })
    const load = cubicRows(src, { x: 0, y: 0, w, h })
    for (let y = 0; y < h * 2; y += 9) {
      const out = new ImageData(w * 2, Math.min(9, h * 2 - y))
      load(out, y)
      assert.deepEqual(out.data, expected.rgba.slice(8 * w * y, 8 * w * (y + out.height)))
    }
  }
  const src = pattern(2, 2)
  src.data.set([255, 255, 255, 0])
  const out = new ImageData(4, 4)
  cubicRows(src, { x: 0, y: 0, w: 2, h: 2 })(out, 0)
  assert.equal(out.data[0], 0)
  assert.ok(out.data[7] > 0 && out.data[7] < 255)
})
