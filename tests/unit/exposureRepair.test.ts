import assert from 'node:assert/strict'
import test from 'node:test'
import { exposureRepair } from '../../src/engine/develop/exposureRepair.ts'
import { defaults, processImage } from '../../src/engine/imaging.ts'

class Pixels {
  width: number
  height: number
  data: Uint8ClampedArray
  constructor(width: number, height: number) {
    this.width = width
    this.height = height
    this.data = new Uint8ClampedArray(width * height * 4)
  }
}
Object.assign(globalThis, { ImageData: Pixels })

type Colour = number | readonly [number, number, number]
type Strip = readonly [columns: number, low: Colour, high?: Colour, alpha?: number]
const rgb = (c: Colour) => (typeof c === 'number' ? [c, c, c] : c)
const neutral = { exposure: 0, highlights: 0, shadows: 0, contrast: 0 }

// Each strip has its own vertical gradient. Column counts give the different
// surfaces their relative area in the meter. No external photo is required.
function frame(...parts: Strip[]) {
  const image = new ImageData(
    parts.reduce((n, p) => n + p[0], 0),
    151,
  )
  let left = 0
  for (const [width, a, b = a, alpha = 255] of parts) {
    const start = rgb(a),
      end = rgb(b)
    for (let y = 0; y < image.height; y++) {
      const row = start.map((v, k) => v + ((end[k] - v) * y) / (image.height - 1))
      for (let x = left; x < left + width; x++) image.data.set([...row, alpha], (y * image.width + x) * 4)
    }
    left += width
  }
  return image
}

function luma(image: ImageData, x: number, y: number) {
  const i = (y * image.width + x) * 4
  return 0.299 * image.data[i] + 0.587 * image.data[i + 1] + 0.114 * image.data[i + 2]
}

function mean(image: ImageData, x: number) {
  let sum = 0
  for (let y = 0; y < image.height; y++) sum += luma(image, x, y)
  return sum / image.height
}

const span = (image: ImageData, x: number) => luma(image, x, image.height - 1) - luma(image, x, 0)
const render = (image: ImageData, plan: ReturnType<typeof exposureRepair>) =>
  processImage(image, { ...defaults, ...plan }, [], true)

function repair(...parts: Strip[]) {
  const source = frame(...parts)
  const bytes = source.data.slice()
  const plan = exposureRepair(source.data)
  const result = render(source, plan)
  assert.deepEqual(source.data, bytes)
  for (let i = 0; i < bytes.length; i += 4) {
    assert.equal(result.data[i + 3], bytes[i + 3])
    if (!bytes[i + 3]) continue
    for (let k = i; k < i + 3; k++) {
      if (bytes[k] > 0 && bytes[k] < 255) assert.ok(result.data[k] > 0 && result.data[k] < 255)
    }
  }
  return { source, result, plan, change: (x: number) => mean(result, x) - mean(source, x) }
}

function between(value: number, min: number, max: number) {
  assert.ok(value >= min && value <= max, `${value} outside [${min}, ${max}]`)
}

test('普通人像与完整灰阶不强拉对比，纯黑白、全透明和空图不虚构细节', () => {
  const portrait = repair([45, [45, 50, 52]], [195, [132, 111, 101], [154, 142, 132]], [60, [191, 201, 212]])
  assert.deepEqual(portrait.plan, neutral)
  assert.deepEqual(repair([300, 0, 255]).plan, neutral)
  assert.deepEqual(repair([150, 0], [150, 255]).plan, neutral)
  assert.deepEqual(repair([300, 12, 200, 0]).plan, neutral)
  assert.deepEqual(exposureRepair(new Uint8ClampedArray()), neutral)
})

test('逆光抬起前景，保留天空渐变，深灰前景只占一成时也不压黑', () => {
  const { source, result, change } = repair(
    [90, [65, 42, 34], [102, 73, 55]],
    [210, [194, 211, 232], [226, 241, 254]],
  )
  // Frozen result of the previous percentile recipe on this sample.
  const old = render(source, { exposure: -1.05, highlights: -16, shadows: 6, contrast: 5 })
  assert.ok(mean(old, 0) < mean(source, 0) - 20)
  between(change(0), 12, 23)
  between(change(90), -9, 0)
  assert.ok(span(result, 90) >= span(source, 90) * 0.95)
  const small = repair([30, 32, 79], [270, 193, 250])
  between(small.change(0), 10, 22)
  between(small.change(30), -9, 0)
})

test('红幕婚宴不按暗红背景整体增曝，偏暗暖色略提亮，浅色衣料仍有纹理', () => {
  const curtain = [201, [81, 7, 13], [147, 29, 47]] as const
  const suit = [41, [18, 20, 24], [42, 44, 49]] as const
  const white = [34, [204, 206, 212], [245, 248, 253]] as const
  const { source, result, change } = repair(
    curtain,
    suit,
    white,
    [21, [109, 72, 61], [160, 111, 92]],
    [3, 255],
  )
  const old = render(source, { exposure: 1.2, highlights: -16, shadows: 20, contrast: 1 })
  assert.ok(mean(old, 276) - mean(source, 276) > 45)
  between(change(276), 5, 15)
  between(change(242), -3, 3)
  between(change(0), 0, 9)
  assert.ok(span(result, 242) >= span(source, 242) * 0.9)
  const balanced = repair(curtain, suit, white, [21, [142, 99, 89], [202, 158, 132]], [3, 255])
  between(balanced.change(276), -3, 3)
})

test('欠曝提亮，夜景保留暗调，孤立点光源不左右测光', () => {
  between(repair([300, 25, 122]).change(0), 14, 26)
  const night = repair([300, 17, 60])
  const lamps = repair([299, 17, 60], [1, 255])
  between(night.change(0), 4, 12)
  assert.deepEqual(lamps.plan, night.plan)
  assert.equal(lamps.change(299), 0)
})

test('过曝压低亮部并展开灰阶，已剪白处保持白色', () => {
  const { source, result, change } = repair([260, 165, 247], [40, 255])
  between(change(0), -35, -16)
  assert.ok(span(result, 0) > span(source, 0))
  for (let y = 1; y < result.height; y++) assert.ok(luma(result, 0, y) >= luma(result, 0, y - 1))
  assert.equal(change(260), 0)
})

test('深色头发与过亮暖色同框时不误判为逆光，压低亮部时保留发丝层次', () => {
  const { source, result, change } = repair(
    [62, 36, 84],
    [110, [221, 192, 174], [248, 224, 205]],
    [128, 208, 250],
  )
  between(change(62), -34, -15)
  between(change(0), -12, 0)
  assert.ok(span(result, 0) >= span(source, 0) * 0.7)
})

test('隐藏 RGB 与低透明度边缘不污染测光，渲染保留透明通道', () => {
  const plain = repair([300, 25, 122])
  const padded = repair([270, 218, 254, 0], [15, 25, 122], [15, [252, 235, 91], [253, 242, 88], 1])
  assert.deepEqual(padded.plan, plain.plan)
  assert.equal(padded.change(0), 0)
  assert.equal(padded.change(270), plain.change(0))
})

test('高饱和招牌与黄色灯光同时出现时保护红色和蓝色通道', () => {
  const { change } = repair(
    [257, 32, 87],
    [20, [254, 10, 5], [254, 72, 63]],
    [13, [240, 240, 1], [243, 244, 3]],
    [10, 220, 254],
  )
  between(change(0), 3, 12)
  between(change(290), -3, 4)
})
