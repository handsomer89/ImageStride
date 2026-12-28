import assert from 'node:assert/strict'
import test from 'node:test'
import { defaults, histogram, processImage, type Adjustments } from '../../src/engine/imaging.ts'

// Only the byte layout of the browser API is needed by these pure pixel tests.
class TestImage {
  data: Uint8ClampedArray
  width: number
  height: number

  constructor(width: number, height: number) {
    this.width = width
    this.height = height
    this.data = new Uint8ClampedArray(width * height * 4)
  }
}
Object.assign(globalThis, { ImageData: TestImage })

function solid(width: number, height: number, rgba: number[]) {
  const image = new ImageData(width, height)
  for (let i = 0; i < image.data.length; i += 4) image.data.set(rgba, i)
  return image
}

function render(input: ImageData, params: Partial<Adjustments>) {
  return processImage(input, { ...defaults, ...params }).data
}

test('identity is free and all operations preserve original pixels and alpha', () => {
  const src = solid(9, 5, [192, 139, 113, 176])
  src.data.set([18, 42, 92, 0])
  const before = src.data.slice()
  assert.equal(processImage(src, defaults), src)
  const params = Object.fromEntries(Object.keys(defaults).map((key) => [key, 30]))
  const output = render(src, { ...params, exposure: 0.2 })
  assert.notDeepEqual(output, before)
  assert.deepEqual(src.data, before)
  assert.deepEqual(output.slice(0, 4), before.slice(0, 4))
  for (let i = 3; i < output.length; i += 4) assert.equal(output[i], before[i])
})

test('histogram counts 256 bins per RGB channel and ignores invisible pixels', () => {
  const src = solid(4, 1, [255, 0, 188, 255])
  src.data.set([10, 20, 30, 0])
  src.data.set([65, 0, 188, 128], 4)
  const [r, g, b] = histogram(src)
  for (const channel of [r, g, b]) {
    assert.equal(channel.length, 256)
    assert.equal(
      channel.reduce((sum, n) => sum + n),
      3,
    )
  }
  assert.equal(r[255], 2)
  assert.equal(r[65], 1)
  assert.equal(g[0], 3)
  assert.equal(b[188], 3)
})

test('exposure uses stops in linear light and tone controls target opposite ends', () => {
  const src = solid(256, 1, [0, 0, 0, 255])
  for (let i = 0; i < 256; i++) src.data.set([i, i, i], 4 * i)
  assert.equal(render(src, { exposure: 1 })[4 * 128], 176)
  assert.equal(render(src, { exposure: -1 })[4 * 128], 92)
  const shadows = render(src, { shadows: 90 })
  const lights = render(src, { highlights: -90 })
  assert.ok(shadows[4 * 50] > 50)
  assert.equal(shadows[4 * 200], 200)
  assert.ok(lights[4 * 200] < 200)
  assert.equal(lights[4 * 50], 50)
  assert.ok(render(src, { blacks: 80 })[0] > 0)
  assert.ok(render(src, { whites: -80 })[4 * 255] < 255)
  assert.ok(render(src, { contrast: 80 })[4 * 40] < 40)
  for (const key of ['blacks', 'whites', 'shadows', 'highlights', 'contrast']) {
    for (const amount of [-100, 100]) {
      const channel = render(src, { [key]: amount })
      for (let i = 4; i < channel.length; i += 4) assert.ok(channel[i] >= channel[i - 4])
    }
  }
})

test('temperature, tint, vibrance and saturation have independent effects', () => {
  const gray = solid(1, 1, [128, 128, 128, 255])
  const warm = render(gray, { temp: 60 })
  const tint = render(gray, { tint: 60 })
  assert.ok(warm[0] > warm[2])
  assert.ok(tint[1] < tint[0] && tint[1] < tint[2])
  const src = solid(1, 1, [180, 150, 110, 255])
  assert.ok(render(src, { vibrance: 90 })[0] > 180)
  const [r, g, b] = render(src, { saturation: -100, vibrance: 90 })
  assert.equal(r, g)
  assert.equal(r, b)
})

test('exposure and white balance lookup matches the full pixel loop byte for byte', () => {
  const src = new ImageData(1024, 1)
  for (let x = 0; x < src.width; x++)
    src.data.set([x % 256, (37 * x) % 256, (253 * x + 19) % 256, [0, 1, 127, 255][x >> 8]], 4 * x)
  const original = src.data.slice()
  for (const soft of [false, true]) {
    for (const values of [
      { exposure: -5 },
      { exposure: 0.36 },
      { exposure: 5 },
      { tint: -41, temp: 37 },
      { exposure: -0.83, temp: -29, tint: 83, brighten: 40, even: 12 },
    ]) {
      const params = { ...defaults, ...values }
      // Sharpness selects the general loop but has no interior pixels to
      // modify on a single row, making it a reference for the same edits.
      const reference = processImage(src, { ...params, sharpness: 1 }, [], soft)
      const result = processImage(src, params, [], soft)
      assert.deepEqual(result.data, reference.data)
    }
  }
  assert.deepEqual(src.data, original)
})

test('portrait mask lifts warm hues, protects cool colors and handles narrow images', () => {
  for (const [w, h] of [
    [1, 1],
    [1, 11],
    [8, 1],
    [14, 9],
  ]) {
    const src = solid(w, h, [199, 139, 115, 255])
    const lifted = render(src, { brighten: 35 })
    assert.ok(lifted[0] > src.data[0])
    assert.deepEqual(render(src, { smooth: 90, even: 60, brighten: 35 }), lifted)
  }
  const cool = solid(5, 5, [50, 123, 210, 255])
  assert.deepEqual(render(cool, { smooth: 80, even: 60, brighten: 50 }), cool.data)
})

test('skin smoothing limits the tonal residual and evening corrects local chroma', () => {
  const src = solid(9, 9, [200, 140, 110, 255])
  const center = 4 * 40
  src.data.set([188, 128, 98, 255], center)
  const smooth = render(src, { smooth: 100 })
  assert.ok(smooth[center] > 188 && smooth[center] < 200)
  const sharp = render(src, { sharpness: 100 })
  assert.ok(sharp[center] < 188)
  src.data.set([218, 132, 105, 255], center)
  const even = render(src, { even: 100 })
  assert.ok(even[center] < 218 && even[center + 1] > 132)
})

test('vignetting protects the center and grain is reproducible', () => {
  const src = solid(9, 9, [150, 150, 150, 255])
  const v = render(src, { vignette: 80 })
  assert.ok(v[0] < 150)
  assert.equal(v[4 * 40], 150)
  assert.equal(v[0], v[4 * 80])
  const grain = render(src, { grain: 45 })
  assert.notDeepEqual(grain, src.data)
  assert.deepEqual(grain, render(src, { grain: 45 }))
})
