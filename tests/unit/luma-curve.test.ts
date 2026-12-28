import { test } from 'node:test'
import assert from 'node:assert/strict'
import { blank } from '../../src/core/model.ts'
import { floatCurve, channels, applyCurves, type CurvePoint, type Curves } from '../../src/engine/curves.ts'
import { lumaCode, lumaCurve, mapLuma } from '../../src/engine/luma.ts'
import { mixPixel, buildTable } from '../../src/engine/mixer.ts'
import { renderCpu } from '../../src/engine/precision/cpu.ts'
import type { LinearSurface } from '../../src/engine/precision/surface.ts'

const s: CurvePoint[] = [[0, 0], [64, 45], [128, 128], [192, 211], [255, 255]]
const lift: CurvePoint[] = [[0, 40], [128, 160], [255, 255]]
const warm: Curves = { rgb: s, red: [[0, 0], [128, 142], [255, 255]], blue: [[0, 0], [128, 116], [255, 255]] }
const decode = (x: number) => x <= .04045 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4
const encode = (x: number) => x <= .0031308 ? x * 12.92 : 1.055 * x ** (1/2.4) - .055
const y = ([r, g, b]: number[]) => .2126 * r + .7152 * g + .0722 * b
const image = (width: number, height: number): LinearSurface => ({
  width, height, scale: 1, transfer: 'srgb',
  data: Uint16Array.from({ length: 3 * width * height }, (_, i) => (i * 11867) & 65535),
})
const render = (input: LinearSurface, curves?: Curves) => renderCpu(input, { ...blank(), curves }, 0).data

test('UI channel order, identity and cache invalidation by value, including in-place edits', () => {
  assert.deepEqual(channels, ['rgb', 'luma', 'red', 'green', 'blue'])
  const input = image(71, 13)
  const identity: CurvePoint[] = [[0, 0], [90, 90], [255, 255]]
  assert.deepEqual(render(input, { luma: identity }), input.data)
  assert.deepEqual(render(input, { ...warm, luma: identity }), render(input, warm))
  assert.equal(lumaCurve(identity), undefined)
  assert.ok(lumaCurve([[1, 1], [253, 253]]))
  const points = structuredClone(s)
  const first = lumaCurve(points)
  assert.equal(first, lumaCurve(s))
  points[1][1]++
  assert.notEqual(first, lumaCurve(points))
})

test('16-bit neutral ramp follows the spline without reversals, extra clipping or 8-bit steps', () => {
  const input = image(256, 256)
  for (let i = 0; i < 65536; i++) input.data.fill(i, 3 * i, 3 * i + 3)
  const output = render(input, { luma: s })
  const spline = floatCurve(s)
  let delta = 0, changes = 0
  for (let j = 0; j < 65536; j++) {
    const i = j * 3
    const step = j ? output[i] - output[i - 3] : 0
    if (step > 0) changes++
    if (step < 0 || step > 2 || output[i] !== output[i+1] || output[i] !== output[i+2]) assert.fail('code ' + j)
    delta = Math.max(delta, Math.abs(output[i] - Math.round(spline[j] * 257)))
  }
  assert.ok(delta <= 1)
  assert.ok(changes > 55000)
  assert.equal(output[0], 0)
  assert.equal(output.at(-1), 65535)
  for (const v of [0, 1, 10, 64, 128, 192, 255]) assert.ok(Math.abs(lumaCode(v, v, v) - v) < .001)
  assert.ok(Math.abs(lumaCode(255, 0, 0) - encode(.2126) * 255) < .001)
})

test('linear chromaticity, target Y, peak bound and near-black colour noise guard', () => {
  const table = lumaCurve(lift)!
  const spline = floatCurve(lift)
  const result = new Float32Array(3)
  const samples = [[0, 0, 0], [128, 128, 128], [255, 255, 255], [179, 125, 86],
    [255, 0, 0], [0, 255, 0], [12, 85, 254], [255, 200, 8], [0, .001, 0], [5, 6, 4]]
  for (const color of samples) {
    const rgb = color.map(v => decode(v / 255))
    const reference = encode(y(rgb)) * 65535
    const lo = Math.min(65534, Math.floor(reference))
    const goal = decode((spline[lo] + (spline[lo+1] - spline[lo]) * (reference - lo)) / 255)
    mapLuma(table, color[0], color[1], color[2], result, 0)
    assert.ok(result.every(v => v >= 0 && v <= 255))
    const out = Array.from(result, v => decode(v / 255))
    assert.ok(Math.abs(y(out) - goal) < 1e-6)
    if (color[0] === 179)
      for (let i = 0; i < 3; i++) assert.ok(Math.abs(out[i] / goal - rgb[i] / y(rgb)) < 1e-5)
    if (color[0] === 255 && !color[1]) {
      assert.equal(result[0], 255)
      assert.ok(result[1] > 0 && result[1] === result[2])
    }
    const span = (a: number[]) => Math.max(...a) - Math.min(...a)
    assert.ok(span(out) <= 4 * span(rgb) + 1e-7)
  }
})

test('byte path preserves alpha and applies RGB + individual channels before Luma exactly once', () => {
  class Pixels {
    width = 4
    height = 1
    data = new Uint8ClampedArray(16)
  }
  Object.assign(globalThis, { ImageData: Pixels })
  const input = new ImageData(4, 1)
  input.data.set([182, 126, 85, 157, 0, 0, 0, 255, 224, 110, 33, 255, 17, 43, 124, 0])
  const actual = applyCurves(input, { ...warm, luma: lift })
  assert.deepEqual(actual.data, applyCurves(applyCurves(input, warm), { luma: lift }).data)
  assert.notDeepEqual(actual.data, applyCurves(applyCurves(input, { luma: lift }), warm).data)
  assert.equal(actual.data[3], 157)
  assert.deepEqual(actual.data.slice(12), input.data.slice(12))
  assert.deepEqual([...applyCurves(input, { luma: lift }).data.slice(4, 7)], [40, 40, 40])
})

test('linear RAW, sRGB16, rotated inspection crop and reduced strips use the same order and curve', () => {
  const input = image(256, 128)
  const linear = { ...input, transfer: undefined }
  const edit = { ...blank(), curves: { ...warm, luma: s }, rotation: 1, mirror: true }
  const entire = renderCpu(linear, edit, 0, 7)
  const crop = { x: .25, y: .125, w: .5, h: .5 }
  const partial = renderCpu(linear, { ...edit, crop }, 0, 1)
  for (let i = 0; i < 128; i++) {
    const offset = ((i + 32) * entire.width + 32) * 3
    assert.deepEqual(partial.data.subarray(i*192, (i+1)*192), entire.data.subarray(offset, offset + 192))
  }
  const down = renderCpu(input, edit, 100, 1)
  assert.deepEqual(down, renderCpu(input, edit, 100, 64))
  const actual = render(input, edit.curves)
  // In a near-gamut green an extra intermediate quantization can move
  // the faint blue by dozens of codes. Compare the *floating* color, not
  // a second pass over an already quantized image.
  const master = floatCurve(warm.rgb)
  const individual = [floatCurve(warm.red), null, floatCurve(warm.blue)]
  const tone = lumaCurve(s)!
  const rgb = new Float32Array(3)
  let max = 0
  for (let i = 0; i < input.data.length; i += 3) {
    for (let c = 0; c < 3; c++) {
      const v = master[input.data[i + c]]
      const pos = v * 257, lo = Math.min(65534, Math.floor(pos))
      const a = individual[c]
      rgb[c] = a ? a[lo] + (a[lo+1] - a[lo]) * (pos - lo) : v
    }
    mapLuma(tone, rgb[0], rgb[1], rgb[2], rgb, 0)
    for (let c = 0; c < 3; c++) max = Math.max(max, Math.abs(actual[i+c] - Math.round(rgb[c] * 257)))
  }
  assert.ok(max <= 1)
  assert.notDeepEqual(actual, render({ ...input, data: render(input, warm) }, { luma: s }))
  assert.notDeepEqual(actual, render({ ...input, data: render(input, { luma: s }) }, warm))
})

test('HSL fully saturated shadows at the black boundary survive Luma with or without an RGB curve', () => {
  const mixer = [{ lum: -37, sat: 31, hue: 0 }]
  const data = Uint16Array.from({ length: 255 * 3 }, (_, i) => i % 3 === 0 ? (1 + i / 3) * 257 : 0)
  const src = { ...image(255, 1), data }
  const lut = buildTable(mixer)
  const mixed = new Float32Array(3)
  const luma: CurvePoint[] = [[0, 0], [128, 148], [255, 255]]
  const tone = lumaCurve(luma)!
  const identity: CurvePoint[] = [[0, 0], [255, 255]]
  for (const rgb of [undefined, identity]) {
    const out = renderCpu(src, { ...blank(), mixer, curves: { rgb, luma } }, 0).data
    for (let i = 0; i < 255; i++) {
      mixed.set([i + 1, 0, 0])
      mixPixel(mixed, 0, lut, true)
      // Example: for red 5, both zero channels can round to -1.33e-15.
      mapLuma(tone, mixed[0], 0, 0, mixed, 0)
      for (let c = 0; c < 3; c++)
        assert.ok(Math.abs(out[3*i+c] - Math.round(mixed[c] * 257)) <= 1, 'red ' + (i+1))
    }
    assert.ok(out[12] > 1200)
  }
})
