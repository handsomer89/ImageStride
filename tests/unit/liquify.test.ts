import test from 'node:test'
import assert from 'node:assert/strict'
import { liquify, type Warp } from '../../src/engine/liquify.ts'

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

function grid() {
  const image = new ImageData(128, 64)
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x++) {
      image.data.set([x * 2, y * 4, 120, 255], 4 * (y * image.width + x))
    }
  }
  return image
}

function at(image: ImageData, x: number, y: number) {
  const start = (y * image.width + x) * 4
  return Array.from(image.data.slice(start, start + 4))
}

function drag(x: number, y: number, dx: number, dy: number, radius: number): Warp {
  return { x: x / 128, y: y / 64, dx: dx / 128, dy: dy / 64, r: radius / 128 }
}

test('empty, zero-sized, stationary and out-of-bounds strokes reuse the source', () => {
  const image = grid()
  assert.equal(liquify(image, []), image)
  assert.equal(
    liquify(image, [
      drag(5, 5, 4, 2, 0),
      drag(10, 12, 0, 0, 10),
      drag(-30, 4, 3, 1, 5),
      drag(10, 3, NaN, 2, 8),
    ]),
    image,
  )
})

test('the center follows both axes and the circular boundary is smooth on a wide canvas', () => {
  const image = grid()
  const original = image.data.slice()
  const out = liquify(image, [drag(64, 32, 7, -5, 24)])
  assert.deepEqual(image.data, original)
  assert.deepEqual(at(out, 71, 27), at(image, 64, 32))
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x++) {
      if (Math.hypot(x - 64, y - 32) >= 24) {
        assert.deepEqual(at(out, x, y), at(image, x, y))
      }
    }
  }
  assert.deepEqual(at(out, 64, 9), at(image, 64, 9))
})

test('a long drag crosses tile boundaries and preserves the grabbed detail', () => {
  const image = grid()
  image.data.set([255, 10, 22, 255], (128 * 12 + 18) * 4)
  const out = liquify(image, [drag(18, 12, 85, 30, 12)])
  assert.deepEqual(at(out, 103, 42), [255, 10, 22, 255])
})

test('sequential strokes follow their path and avoid repeated subpixel interpolation', () => {
  const image = grid()
  image.data.set([17, 246, 22, 255], (128 * 30 + 31) * 4)
  const first = drag(31, 30, 1.5, 0.5, 12)
  const second = drag(32.5, 30.5, 0.5, 5.5, 15)
  const out = liquify(image, [first, second])
  assert.deepEqual(at(out, 33, 36), [17, 246, 22, 255])
  assert.notDeepEqual(at(liquify(image, [second, first]), 33, 36), at(out, 33, 36))
})

test('bilinear coordinates interpolate all four neighbors without leaking hidden RGB', () => {
  const image = grid()
  const warp = drag(4.5, 8.5, 0.5, 0.5, 8)
  assert.deepEqual(at(liquify(image, [warp]), 5, 9), [9, 34, 120, 255])
  for (const y of [8, 9]) {
    image.data.set([255, 0, 0, 0, 0, 0, 255, 255], (128 * y + 4) * 4)
  }
  assert.deepEqual(at(liquify(image, [warp]), 5, 9), [0, 0, 255, 128])
})

test('sampling at a canvas boundary clamps instead of wrapping into an adjacent row', () => {
  const image = grid()
  const out = liquify(image, [drag(0, 1, 2, 0, 10), drag(127, 63, -1, -2, 10)])
  assert.deepEqual(at(out, 0, 1), at(image, 0, 1))
  assert.deepEqual(at(out, 127, 63), at(image, 127, 63))
  assert.deepEqual(at(out, 126, 61), at(image, 127, 63))
})
