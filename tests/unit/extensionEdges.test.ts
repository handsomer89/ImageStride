import assert from 'node:assert/strict'
import test from 'node:test'
import { blendStrip, matchExtension } from '../../src/engine/generation/edges.ts'

function raster(width: number, height: number, sample: (x: number, y: number) => number, alpha = 255) {
  const data = new Uint8ClampedArray(width * height * 4)
  for (let y = 0, p = 0; y < height; y++)
    for (let x = 0; x < width; x++, p += 4) {
      const value = sample(x, y)
      data.set([value, value + 5, value + 11, alpha], p)
    }
  return { width, height, data } as ImageData
}

test('四边顺着原有斜率过渡，保留模型轻微透明度、原片、重叠线和远端颜色', () => {
  for (const vertical of [true, false])
    for (const leading of [true, false]) {
      const distance = (x: number, y: number) => (vertical ? x : y)
      const depth = 20
      const photo = raster(
        vertical ? 2 : 7,
        vertical ? 7 : 2,
        (x, y) => 150 - 2 * (leading ? distance(x, y) : 1 - distance(x, y)),
      )
      const strip = raster(
        vertical ? depth + 1 : 7,
        vertical ? 7 : depth + 1,
        (x, y) => 120 + 2 * (leading ? depth - distance(x, y) : distance(x, y)),
        253,
      )
      const before = photo.data.slice()
      blendStrip(strip, photo, vertical, leading)
      assert.deepEqual(photo.data, before)
      const at = (row: number) => (leading ? depth - row : row) * (vertical ? 4 : 4 * strip.width)
      assert.equal(strip.data[at(0)], 120)
      assert.equal(strip.data[at(1)], 152)
      assert.equal(strip.data[at(depth)], 160)
      let residual = 30
      for (let row = 1; row <= depth; row++) {
        const p = at(row)
        const current = strip.data[p] - (120 + row * 2)
        assert.ok(current <= residual && residual - current <= 3)
        assert.equal(strip.data[p + 3], 253)
        residual = current
      }
    }
})

test('逆向错位的明暗边缘不会形成突变，透明像素及隐藏的颜色不参与校正', () => {
  const strip = raster(15, 5, (x) => (x === 0 ? 100 : 116))
  const photo = raster(2, 5, (x) => (x === 1 ? 130 : 134))
  photo.data.set([255, 0, 255, 0], (2 * 2 + 1) * 4)
  strip.data.set([250, 5, 0, 90], (3 * 15 + 4) * 4)
  const previous = strip.data.slice()
  blendStrip(strip, photo, true, false)
  assert.ok(Math.abs(strip.data[4] - 130) <= 6)
  assert.deepEqual(strip.data.slice(2 * 60, 3 * 60), previous.slice(2 * 60, 3 * 60))
  const hole = (3 * 15 + 4) * 4
  assert.deepEqual(strip.data.slice(hole, hole + 4), previous.slice(hole, hole + 4))
  for (let i = 0; i < strip.data.length; i += 4)
    if (i !== hole) assert.equal(strip.data[i + 2] - strip.data[i], 11)
})

test('只加强生成区已有的微弱纹理，不复制原片纹理，平坦区和已匹配的细节不变', () => {
  const pattern = (y: number) => (y % 2 ? 1 : -1)
  const render = (inner: number, outer: number) => {
    const photo = raster(2, 41, (_, y) => 120 + inner * pattern(y))
    const strip = raster(25, 41, (_, y) => 120 + outer * pattern(y))
    blendStrip(strip, photo, true, false)
    return strip
  }
  const stronger = render(10, 2)
  const opposite = render(-10, 2)
  const flat = render(10, 0)
  const matched = render(2, 2)
  for (let y = 12; y < 28; y++) {
    const p = (25 * y + 6) * 4
    const contrast = (stronger.data[p] - 120) * pattern(y)
    assert.ok(contrast > 2 && contrast <= 4)
    assert.equal(opposite.data[p], stronger.data[p])
    assert.equal(stronger.data[p + 1] - stronger.data[p], 5)
    assert.equal(flat.data[p], 120)
    assert.equal(matched.data[p], 120 + 2 * pattern(y))
  }
})

test('四边同时扩图只写入外侧，窄边可以安全退回单列参考', () => {
  for (const [w, h, pad] of [
    [9, 7, 5],
    [1, 3, 1],
  ]) {
    const width = w + pad * 2
    const height = h + pad * 2
    const photo = {
      width: w,
      height: h,
      getContext: () => ({
        getImageData(x: number, y: number, a: number, b: number) {
          assert.ok(x >= 0 && y >= 0 && x + a <= w && y + b <= h)
          return raster(a, b, () => 110)
        },
      }),
    } as unknown as HTMLCanvasElement
    const writes = new Set<number>()
    const ctx = {
      canvas: { width, height },
      getImageData(x: number, y: number, a: number, b: number) {
        assert.ok(x >= 0 && y >= 0 && x + a <= width && y + b <= height)
        return raster(a, b, () => 80)
      },
      putImageData(data: ImageData, x: number, y: number, left: number, top: number, a: number, b: number) {
        for (let j = top; j < top + b; j++)
          for (let i = left; i < left + a; i++) {
            const px = x + i
            const py = y + j
            assert.ok(px < pad || px >= pad + w || py < pad || py >= pad + h)
            if (px === pad - 1 || px === pad + w || py === pad - 1 || py === pad + h)
              assert.equal(data.data[(j * data.width + i) * 4], 110)
            writes.add(py * width + px)
          }
      },
    } as unknown as CanvasRenderingContext2D
    matchExtension(ctx, photo, pad, pad)
    assert.equal(writes.size, 2 * (w + h) * Math.min(3, pad))
  }
})
