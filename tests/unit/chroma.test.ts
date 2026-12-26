import assert from 'node:assert/strict'
import test from 'node:test'
import { performance } from 'node:perf_hooks'
import { blotchRadius, reduceBlotches } from '../../src/engine/develop/chroma.ts'
import { adjustMicro, developCpu, reduceNoise } from '../../src/engine/develop/noise.ts'
import { developDefaults, developPad, noiseParams } from '../../src/engine/develop/settings.ts'

globalThis.ImageData = class {
  width: number
  height: number
  data: Uint8ClampedArray
  constructor(w: number, h: number) {
    this.width = w
    this.height = h
    this.data = new Uint8ClampedArray(w * h * 4)
  }
} as typeof ImageData

const report = process.env.IMAGESTRIDE_CHROMA_BENCH === '1'
const hair = [26, 22, 27]
const curtain = [125, 18, 33]
const classic = { ...developDefaults, colorNoise: 65 }
function generator(seed: number) {
  return () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296 - 0.5) * Math.sqrt(12)
}

// Independent magenta and blue-green fields with a known clean reference.
// Preserve neutral texture in both images, add fine RGB grain to the input.
function fixture(base: number[], spacing: number, seed = 369, folds = false, w = 384, h = 256) {
  const clean = new ImageData(w, h)
  const noisy = new ImageData(w, h)
  const random = generator(seed)
  const cols = Math.ceil(w / spacing) + 1,
    rows = Math.ceil(h / spacing) + 1
  const grid = () => Float32Array.from({ length: cols * rows }, random)
  const magenta = grid(),
    cyan = grid()
  function sample(x: number, y: number, data: Float32Array) {
    const u = x / spacing,
      v = y / spacing
    const i = Math.floor(u) + cols * Math.floor(v)
    const a = u % 1,
      b = v % 1
    return (
      1.5 *
      ((data[i] * (1 - a) + data[i + 1] * a) * (1 - b) +
        (data[i + cols] * (1 - a) + data[i + cols + 1] * a) * b)
    )
  }
  for (let y = 0, p = 0; y < h; y++) {
    for (let x = 0; x < w; x++, p += 4) {
      const m = 3.5 * sample(x, y, magenta)
      const c = 3.5 * sample(x, y, cyan)
      const texture = 3 * random()
      const illumination = folds ? 1 + 0.18 * Math.sin((2 * Math.PI * (x + 0.12 * y)) / 61) : 1
      const chroma = [m - 0.7 * c, -0.5 * m + 0.26 * c, 0.75 * m + 0.71 * c]
      for (let k = 0; k < 3; k++) {
        const reference = base[k] * illumination + texture
        clean.data[p + k] = reference
        noisy.data[p + k] = reference + chroma[k] + 2 * random()
      }
      noisy.data[p + 3] = clean.data[p + 3] = 255
    }
  }
  return { clean, noisy }
}

// Use block averages to measure broad colour error rather than counting
// individual grain twice. A neutral luminance change cancels in U and V.
function error(reference: ImageData, image: ImageData, block = 4) {
  const { width, height, data } = reference
  const out = image.data
  let squares = 0,
    count = 0
  for (let y = 0; y + block <= height; y += block) {
    for (let x = 0; x + block <= width; x += block) {
      let u = 0,
        v = 0
      for (let j = 0; j < block; j++)
        for (let i = 0; i < block; i++) {
          const p = 4 * ((y + j) * width + x + i)
          const g = out[p + 1] - data[p + 1]
          u += out[p] - data[p] - g
          v += out[p + 2] - data[p + 2] - g
        }
      squares += u * u + v * v
      count += 2
    }
  }
  return Math.sqrt(squares / count) / (block * block)
}

function cut(image: ImageData, x: number, y: number, w: number, h: number) {
  const part = new ImageData(w, h)
  for (let j = 0; j < h; j++) {
    const p = ((y + j) * image.width + x) * 4
    part.data.set(image.data.subarray(p, p + 4 * w), 4 * j * w)
  }
  return part
}

test('关闭完全旁路，不改原图、透明像素和 alpha，8 位亮度逐像素一致', () => {
  const luma = (d: Uint8ClampedArray, p: number) => 299 * d[p] + 587 * d[p + 1] + 114 * d[p + 2]
  const rounded = (v: number) => Math.floor((v + 500) / 1000)
  const random = generator(170)
  let changed = 0,
    max = 0
  for (const base of [hair, curtain, [247, 252, 251], [3, 1, 5], [250, 34, 7], [178, 136, 108]]) {
    const { noisy } = fixture(base, 7, 1849, false, 173, 117)
    const d = noisy.data
    for (let p = 0; p < d.length; p += 4) d[p + 3] = p % 52 === 0 ? 0 : 128 + 70 * random()
    const before = d.slice()
    assert.equal(reduceBlotches(noisy, 0), noisy)
    assert.equal(reduceBlotches(noisy, NaN), noisy)
    assert.equal(reduceBlotches(noisy, -1), noisy)
    for (const strength of [33, 73, 100]) {
      const out = reduceBlotches(noisy, strength).data
      for (let p = 0; p < d.length; p += 4) {
        const y = luma(d, p),
          z = luma(out, p)
        max = Math.max(max, Math.abs(z - y))
        assert.equal(rounded(y), rounded(z))
        assert.equal(d[p + 3], out[p + 3])
        if (!d[p + 3]) assert.deepEqual(d.subarray(p, p + 4), out.subarray(p, p + 4))
        if (d[p] !== out[p] || d[p + 1] !== out[p + 1] || d[p + 2] !== out[p + 2]) changed++
      }
    }
    assert.deepEqual(d, before)
  }
  assert.ok(changed > 70000)
  assert.ok(max <= 298)
  if (report) console.log({ changed, peakLumaDrift: max / 1000 })
})

test('色斑尺度 5、8、12 像素，经典降噪后补降残留，强度平滑递增', () => {
  for (const base of [hair, curtain])
    for (const spacing of [5, 8, 12]) {
      const { clean, noisy } = fixture(base, spacing)
      const normal = reduceNoise(noisy, classic)
      const raw = error(clean, noisy)
      const original = error(clean, normal)
      const results = [20, 45, 70, 100].map((v) => error(clean, reduceBlotches(normal, v)))
      const alone = error(clean, reduceBlotches(noisy, 70))
      if (report)
        console.log({ material: base === hair ? 'hair' : 'curtain', spacing, raw, original, alone, results })
      assert.ok(alone < raw * 0.82)
      assert.ok(results[2] < original * 0.82)
      assert.ok(results[3] < original * 0.77)
      let last = original
      for (const n of results) {
        assert.ok(n < last)
        last = n
      }
    }
})

test('红幕褶皱沿其原有亮度变化保色，同时减少叠加的蓝绿与洋红色块', () => {
  const { clean, noisy } = fixture(curtain, 8, 173, true)
  const after = reduceBlotches(clean, 100)
  const variation = error(clean, after, 1)
  const before = reduceNoise(noisy, classic)
  const corrected = reduceBlotches(before, 70)
  const a = error(clean, before),
    b = error(clean, corrected)
  if (report) console.log({ foldColourChange: variation, classic: a, combined: b })
  assert.ok(variation < 1.6)
  assert.ok(b < a * 0.84)
})

test('高饱和红幕与黑发、等亮异色边、妆容细线和发丝细纹无跨边色晕', () => {
  const img = new ImageData(240, 160)
  const pairs = [
    [curtain, hair],
    [
      [90, 18, 30],
      [35, 45, 35],
    ], // both Y=41
    [
      [195, 144, 123],
      [211, 127, 118],
    ],
    [
      [106, 108, 120],
      [118, 102, 119],
    ],
  ]
  for (const [a, b] of pairs)
    for (const width of [1, 3, 20, 128]) {
      for (let y = 0, p = 0; y < img.height; y++)
        for (let x = 0; x < img.width; x++, p += 4) {
          const c = x >= 112 && x < 112 + width ? b : a
          const fine = ((x * 3 + y * 11) % 7) - 3
          for (let k = 0; k < 3; k++) img.data[p + k] = c[k] + fine
          img.data[p + 3] = 255
        }
      assert.deepEqual(reduceBlotches(img, 100).data, img.data)
    }
})

test('任意起点和紧靠图边的百分百预览，保留 12 像素上下文后与整图逐字节一致', () => {
  assert.equal(blotchRadius, 12)
  const { noisy } = fixture(curtain, 8, 461, true, 319, 207)
  for (let p = 0; p < noisy.data.length; p += 4) if (p % 43 < 8) noisy.data[p + 3] = p % 13
  const expected = reduceBlotches(noisy, 83)
  for (const [x, y, w, h] of [
    [0, 0, 99, 48],
    [37, 22, 110, 53],
    [203, 161, 116, 46],
    [91, 197, 3, 9],
    [9, 31, 78, 1],
    [156, 95, 1, 1],
  ]) {
    const left = Math.max(0, x - blotchRadius),
      top = Math.max(0, y - blotchRadius)
    const right = Math.min(noisy.width, x + w + blotchRadius),
      bottom = Math.min(noisy.height, y + h + blotchRadius)
    const preview = reduceBlotches(cut(noisy, left, top, right - left, bottom - top), 83)
    assert.deepEqual(cut(preview, x - left, y - top, w, h).data, cut(expected, x, y, w, h).data)
  }
})

test('不可见的 RGB 不参与拟合或边缘判定，极窄图和透明图仍然有效', () => {
  for (const [w, h] of [
    [1, 1],
    [1, 16],
    [13, 1],
    [23, 24],
    [128, 95],
  ]) {
    const { noisy } = fixture(hair, 5, 293, false, w, h)
    for (let i = 3; i < noisy.data.length; i += 12) noisy.data[i] = 0
    const out = reduceBlotches(noisy, 66)
    for (let i = 0; i < noisy.data.length; i += 12) noisy.data.set([255, 0, 255], i)
    const changed = reduceBlotches(noisy, 66)
    for (let p = 0; p < noisy.data.length; p += 4) {
      const expected = noisy.data[p + 3] ? out : noisy
      for (let k = 0; k < 4; k++) assert.equal(changed.data[p + k], expected.data[p + k])
    }
  }
})

test('经典降噪、减少彩斑、微对比度顺序与 100% 局部预览一致', () => {
  const { noisy } = fixture(curtain, 7, 782, true, 251, 171)
  const settings = {
    ...classic,
    colorSmoothness: 100,
    luminance: 35,
    blotches: 71,
    amount: 40,
    radius: 2.5,
    texture: 16,
    clarity: 26,
  }
  assert.equal(developCpu(noisy, { ...developDefaults, blotches: 0 }), noisy)
  const expected = adjustMicro(reduceBlotches(reduceNoise(noisy, settings), settings.blotches), settings)
  const complete = developCpu(noisy, settings)
  assert.deepEqual(complete.data, expected.data)
  const pad = noiseParams(settings).step + blotchRadius + developPad
  assert.equal(pad, 33)
  const tile = cut(noisy, 61 - pad, 55 - pad, 89 + 2 * pad, 52 + 2 * pad)
  const preview = developCpu(tile, settings)
  assert.deepEqual(cut(preview, pad, pad, 89, 52).data, cut(complete, 61, 55, 89, 52).data)
})

if (report)
  test('单独测量低频彩斑算子的运行时间，不含读图与传统降噪', () => {
    for (const [w, h] of [
      [480, 360],
      [1024, 683],
      [1920, 1280],
      [6040, 4032],
    ]) {
      const src = new ImageData(w, h),
        tile = fixture(curtain, 8, 92, true).noisy
      for (let y = 0; y < h; y++) {
        const start = (y % tile.height) * tile.width * 4
        for (let x = 0; x < w; x += tile.width) {
          const n = Math.min(tile.width, w - x)
          src.data.set(tile.data.subarray(start, start + n * 4), 4 * (y * w + x))
        }
      }
      const times = []
      for (let i = 0; i < 3; i++) {
        const start = performance.now()
        const out = reduceBlotches(src, 70)
        times.push(Math.round(performance.now() - start))
        assert.equal(out.data.length, src.data.length)
      }
      console.log({ w, h, times, median: [...times].sort((a, b) => a - b)[1] })
    }
  })
