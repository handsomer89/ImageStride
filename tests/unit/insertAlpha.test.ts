import assert from 'node:assert/strict'
import test from 'node:test'
import { materialBounds } from '../../src/engine/generation/alpha.ts'

function frame(width: number, height: number) {
  const data = new Uint8ClampedArray(width * height * 4)
  function put(x: number, y: number, alpha: number, w = 1, h = 1) {
    for (let v = y; v < y + h; v++)
      for (let u = x; u < x + w; u++) data.set([7, 218, 66, alpha], (v * width + u) * 4)
  }
  return { width, height, data, put }
}

test('透明物件不因画布角落的孤点和边缘噪声而缩小', () => {
  const img = frame(128, 96)
  img.put(40, 32, 210, 20, 18)
  img.put(0, 0, 255)
  img.put(126, 95, 119, 2)
  img.put(105, 12, 23, 6, 6)
  img.put(1, 37, 2)
  assert.deepEqual(materialBounds(img), { x: 38, y: 30, width: 24, height: 22 })
  assert.equal(img.data[(37 * img.width + 1) * 4 + 3], 0)
})

test('斜向连接的细线、微弱投影和绿色材质均保留，边沿不被裁短', () => {
  const img = frame(128, 96)
  img.put(40, 32, 215, 20, 18)
  for (let i = 0; i < 9; i++) img.put(60 + i, 31 - i, 12)
  img.put(43, 52, 21, 30, 3)
  img.put(60, 53, 45)
  const before = img.data.slice()
  assert.deepEqual(materialBounds(img), { x: 38, y: 21, width: 37, height: 36 })
  assert.deepEqual(img.data, before)
})

test('独立小物件在大画布中仍能定位，多个主体都纳入裁剪范围', () => {
  const img = frame(512, 512)
  img.put(240, 255, 255, 3, 3)
  assert.deepEqual(materialBounds(img), { x: 232, y: 247, width: 19, height: 19 })
  img.put(360, 200, 180, 6, 4)
  assert.deepEqual(materialBounds(img), { x: 232, y: 192, width: 142, height: 74 })
})

test('不将近透明的底色当作贯穿整张画布的投影，且换行处没有错误连接', () => {
  const img = frame(80, 70)
  img.put(0, 0, 11, img.width, img.height)
  img.put(72, 30, 255, 8, 6)
  img.put(0, 32, 255)
  assert.deepEqual(materialBounds(img), { x: 70, y: 28, width: 10, height: 10 })
})

test('仅散点、实色整图、无数据和非法尺寸都不能冒充透明素材', () => {
  const img = frame(64, 64)
  for (let y = 0; y < img.height; y += 4) for (let x = 0; x < img.width; x += 4) img.put(x, y, 210)
  assert.throws(() => materialBounds(img), /独立的透明物件/)
  img.data.fill(255)
  assert.throws(() => materialBounds(img), /独立的透明物件/)
  img.data.fill(0)
  assert.throws(() => materialBounds(img), /独立的透明物件/)
  assert.throws(() => materialBounds({ ...img, width: 65 }), /尺寸/)
})
