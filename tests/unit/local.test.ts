import test from 'node:test'
import assert from 'node:assert/strict'
import { applyLocal, localDefaults, type LocalAdjust } from '../../src/engine/localAdjust.ts'

class TestImage {
  width: number
  height: number
  data: Uint8ClampedArray
  constructor(width: number, height: number) {
    this.width = width
    this.height = height
    this.data = new Uint8ClampedArray(width * height * 4)
  }
}
Object.assign(globalThis, { ImageData: TestImage })

function patch(w = 11, h = 11, color = [128, 128, 128, 255]) {
  const image = new ImageData(w, h)
  for (let i = 0; i < image.data.length; i += 4) image.data.set(color, i)
  return image
}
function red(src: ImageData, x: number, y = 0) {
  return src.data[(y * src.width + x) * 4]
}

test('local adjustments preserve the original and overlay is display-only', () => {
  const source = patch()
  const original = source.data.slice()
  assert.equal(applyLocal(source, localDefaults), source)
  const overlay = applyLocal(source, localDefaults, true)
  assert.ok(red(overlay, 5, 5) > 128)
  assert.equal(red(overlay, 0, 0), 128)
  assert.deepEqual(source.data, original)
  assert.deepEqual(applyLocal(source, localDefaults).data, original)
})

test('radial axes, angle, feathering and inversion control a soft elliptical selection', () => {
  const source = patch()
  const local = { ...localDefaults, exposure: 1, rx: 46, ry: 15, feather: 80 }
  const result = applyLocal(source, local)
  assert.equal(red(result, 5, 5), 176)
  assert.ok(red(result, 8, 5) > 128 && red(result, 8, 5) < 176)
  assert.equal(red(result, 5, 8), 128)
  const rotated = applyLocal(source, { ...local, angle: 90 })
  assert.equal(red(rotated, 5, 8), red(result, 8, 5))
  const inverse = applyLocal(source, { ...local, invert: true })
  assert.equal(red(inverse, 5, 5), 128)
  assert.equal(red(inverse, 5, 8), 176)
})

test('linear gradients respond to angle, width and center position', () => {
  const source = patch()
  const local: LocalAdjust = { ...localDefaults, kind: 'linear', exposure: 1 }
  const out = applyLocal(source, local)
  assert.deepEqual([red(out, 0), red(out, 5), red(out, 10)], [128, 152, 176])
  const down = applyLocal(source, { ...local, x: 75, angle: 90, feather: 0 })
  assert.equal(red(down, 0, 7), 128)
  assert.equal(red(down, 0, 8), 176)
  assert.equal(red(down, 10, 8), 176)
})

test('luminance selection follows original tones including threshold feathering', () => {
  const source = patch(5, 1)
  const values = [63, 90, 128, 167, 205]
  values.forEach((v, i) => source.data.set([v, v, v], 4 * i))
  const local: LocalAdjust = {
    ...localDefaults,
    kind: 'luminance',
    low: 40,
    high: 60,
    feather: 0,
    exposure: 1,
  }
  const hard = applyLocal(source, local)
  assert.deepEqual(
    values.map((_, i) => red(hard, i)),
    [63, 90, 176, 167, 205],
  )
  const soft = applyLocal(source, { ...local, feather: 20 })
  assert.ok(red(soft, 1) > 90 && red(soft, 3) > 167)
  assert.equal(red(soft, 0), 63)
})

test('temperature and saturation leave transparent pixels and alpha untouched', () => {
  const source = patch(2, 1, [160, 120, 80, 85])
  source.data[3] = 0
  const local: LocalAdjust = { ...localDefaults, kind: 'luminance', low: 0, high: 100 }
  const warm = applyLocal(source, { ...local, temp: 60 })
  assert.deepEqual(Array.from(warm.data.slice(0, 4)), [160, 120, 80, 0])
  assert.ok(warm.data[4] > 160 && warm.data[6] < 80)
  const gray = applyLocal(source, { ...local, saturation: -100 })
  assert.equal(gray.data[4], gray.data[5])
  assert.equal(gray.data[5], gray.data[6])
  assert.equal(gray.data[7], 85)
})
