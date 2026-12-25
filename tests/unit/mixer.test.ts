import test from 'node:test'
import assert from 'node:assert/strict'
import { colorNames, mixColors, type Mix } from '../../src/engine/mixer.ts'

class TestImage {
  width: number
  height: number
  data: Uint8ClampedArray
  constructor(width: number, height: number) {
    this.width = width
    this.height = height
    this.data = new Uint8ClampedArray(4 * width * height)
  }
}
Object.assign(globalThis, { ImageData: TestImage })

const wheel = [
  [240, 0, 0],
  [240, 120, 0],
  [240, 240, 0],
  [0, 240, 0],
  [0, 240, 240],
  [0, 0, 240],
  [120, 0, 240],
  [240, 0, 240],
]
function strip(colors: number[][]) {
  const image = new ImageData(colors.length, 1)
  colors.forEach((rgb, i) => image.data.set([...rgb, 255], i * 4))
  return image
}
function settings(values: Partial<Mix> = {}) {
  return colorNames.map(() => ({ hue: 0, sat: 0, lum: 0, ...values }))
}

test('empty and zero HSL settings reuse the source object', () => {
  const original = strip(wheel)
  assert.equal(mixColors(original, []), original)
  assert.equal(mixColors(original, settings()), original)
})

test('hue shifts follow both neighbors around the wheel using the original band once', () => {
  const original = strip(wheel)
  const before = original.data.slice()
  for (const direction of [-1, 1]) {
    const result = mixColors(original, settings({ hue: direction * 100 }))
    const expected = wheel.map((_, i) => wheel[(i + direction + wheel.length) % wheel.length])
    assert.deepEqual(result.data, strip(expected).data)
    assert.deepEqual(original.data, before)
  }
})

test('desaturating one band preserves the adjacent centers and original brightness', () => {
  const mixer = settings()
  mixer[1].sat = -100
  const original = strip(wheel)
  const result = mixColors(original, mixer)
  const expected = wheel.map((rgb, i) => (i === 1 ? [120, 120, 120] : rgb))
  assert.deepEqual(result.data, strip(expected).data)
})

test('red adjustments taper smoothly across the magenta and orange boundary', () => {
  const mixer = settings()
  mixer[0].sat = -100
  const pixels = strip(
    Array.from({ length: 361 }, (_, i) => [240, Math.max(0, i - 240), Math.max(0, 240 - i)]),
  )
  const out = mixColors(pixels, mixer)
  for (let i = 4; i < out.data.length; i += 4) {
    for (let k = 0; k < 3; k++) assert.ok(Math.abs(out.data[i + k] - out.data[i + k - 4]) <= 3)
  }
  assert.deepEqual(Array.from(out.data.slice(960, 963)), [120, 120, 120])
})

test('neutral, transparent and partially transparent pixels retain their expected channels', () => {
  const original = strip([
    [0, 0, 0],
    [142, 142, 142],
    [204, 200, 202],
    [255, 255, 255],
    [220, 0, 0],
    [200, 160, 90],
  ])
  original.data[19] = 0
  original.data[23] = 128
  const result = mixColors(original, settings({ hue: 100, sat: 100, lum: -100 }))
  assert.deepEqual(result.data.slice(0, 20), original.data.slice(0, 20))
  assert.equal(result.data[23], 128)
  assert.notDeepEqual(result.data.slice(20, 23), original.data.slice(20, 23))
})

test('saturation and lightness adjustments are independent', () => {
  const sample = strip([[170, 120, 70]])
  const saturated = mixColors(sample, settings({ sat: 60 }))
  assert.ok(saturated.data[0] > 170 && saturated.data[2] < 70)
  assert.equal(saturated.data[0] + saturated.data[2], 240)
  for (const direction of [-1, 1]) {
    const result = mixColors(sample, settings({ lum: direction * 80 }))
    for (let i = 0; i < 3; i++) assert.ok((result.data[i] - sample.data[i]) * direction > 0)
  }
})
