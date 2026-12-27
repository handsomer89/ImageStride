import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile } from 'node:fs/promises'
import {
  backgroundSize,
  checkBackgroundSize,
  inspectBackground,
  maxBackgroundBytes,
} from '../../src/engine/masks/backgroundFile.ts'

function be(value: number) {
  return [value >> 8, value & 255]
}
function le(value: number) {
  return [value, value >>> 8, value >>> 16, value >>> 24].map((n) => n & 255)
}
function four(code: string) {
  return [...code].map((c) => c.charCodeAt(0))
}
function buffer(bytes: number[]) {
  return new Uint8Array(bytes).buffer
}
function chunk(type: string, body: number[]) {
  return [...four(type), ...le(body.length), ...body, ...(body.length % 2 ? [0] : [])]
}
function webp(...chunks: number[][]) {
  const payload = [...four('WEBP'), ...chunks.flat()]
  return buffer([...four('RIFF'), ...le(payload.length), ...payload])
}
function jpeg(w: number, h: number, marker = 0xc0) {
  return buffer([
    0xff,
    0xd8,
    0xff,
    0xe1,
    0,
    8,
    ...four('Exif'),
    0,
    0,
    0xff,
    0xff,
    marker,
    0,
    11,
    8,
    ...be(h),
    ...be(w),
    1,
    1,
    0x11,
    0,
  ])
}
function vp8(w: number, h: number) {
  return chunk('VP8 ', [0, 0, 0, 0x9d, 1, 0x2a, ...le(w).slice(0, 2), ...le(h).slice(0, 2)])
}
function vp8l(w: number, h: number) {
  return chunk('VP8L', [0x2f, ...le(w - 1 + ((h - 1) << 14))])
}
function vp8x(w: number, h: number, flags = 0) {
  return chunk('VP8X', [flags, 0, 0, 0, ...le(w - 1).slice(0, 3), ...le(h - 1).slice(0, 3)])
}

test('按真实 PNG 文件头读取内置样片尺寸，限制动画和伪装文件', async () => {
  const png = await readFile(new URL('../../src/assets/summer.png', import.meta.url))
  const bytes = Uint8Array.from(png).buffer
  assert.deepEqual(inspectBackground(bytes), { type: 'image/png', width: 1536, height: 1024 })
  assert.throws(() => inspectBackground(bytes.slice(0, 30)), /有效/)
  const animated = bytes.slice(0)
  new Uint8Array(animated, 37, 4).set(four('acTL'))
  assert.throws(() => inspectBackground(animated), /静态/)
  new DataView(bytes).setUint32(16, 999999)
  assert.throws(() => inspectBackground(bytes), /16384/)
  assert.throws(() => inspectBackground(buffer(four('<svg width="3840">'))), /有效/)
})

test('JPEG 跳过 EXIF 和标记填充，兼容基线及渐进式编码', () => {
  for (const code of [0xc0, 0xc2])
    assert.deepEqual(inspectBackground(jpeg(6048, 4024, code)), {
      type: 'image/jpeg',
      width: 6048,
      height: 4024,
    })
  assert.throws(() => inspectBackground(jpeg(500, 400).slice(0, -2)), /有效/)
  const malformed = jpeg(500, 400)
  new DataView(malformed).setUint16(4, 0)
  assert.throws(() => inspectBackground(malformed), /有效/)
  assert.throws(() => inspectBackground(jpeg(16385, 3)), /16384/)
})

test('WebP 识别有损、无损和带透明通道的扩展头，核验实际帧大小', () => {
  const info = { type: 'image/webp', width: 500, height: 307 }
  for (const frame of [vp8(500, 307), vp8l(500, 307)]) {
    assert.deepEqual(inspectBackground(webp(frame)), info)
    assert.deepEqual(inspectBackground(webp(vp8x(500, 307, 16), chunk('ALPH', [0, 0, 0]), frame)), info)
    assert.throws(() => inspectBackground(webp(vp8x(500, 306), frame)), /有效/)
    assert.throws(() => inspectBackground(webp(vp8x(500, 307, 2), frame)), /静态/)
    assert.throws(() => inspectBackground(webp(frame).slice(0, -1)), /有效/)
  }
  assert.throws(() => inspectBackground(webp(vp8x(1, 1), vp8l(8193, 400))), /有效/)
  assert.throws(() => inspectBackground(webp(vp8x(16385, 1), vp8l(1, 1))), /16384/)
  assert.throws(() => inspectBackground(webp(vp8x(432, 789))), /有效/)
})

test('在解码前拒绝过大源文件，按比例限制最长边并防止出现零像素', () => {
  assert.equal(maxBackgroundBytes, 256 * 1024 * 1024)
  assert.doesNotThrow(() => checkBackgroundSize(maxBackgroundBytes))
  assert.throws(() => checkBackgroundSize(maxBackgroundBytes + 1), /256 MiB/)
  assert.throws(() => inspectBackground(new ArrayBuffer(0)), /为空/)
  assert.throws(() => backgroundSize(0, 2), /16384/)
  assert.throws(() => backgroundSize(8001, 8000), /6400 万/)
  assert.deepEqual(backgroundSize(8000, 8000), { w: 1600, h: 1600 })
  assert.deepEqual(backgroundSize(8000, 5000), { w: 1600, h: 1000 })
  assert.deepEqual(backgroundSize(1, 16384), { w: 1, h: 1600 })
  assert.deepEqual(backgroundSize(1024, 1500), { w: 1024, h: 1500 })
})

test('4500 万像素相机素材保留原始头部尺寸，预览仍限制为长边 1600', () => {
  const bytes = jpeg(8256, 5504, 0xc2)
  assert.doesNotThrow(() => checkBackgroundSize(38 * 1024 * 1024))
  assert.deepEqual(inspectBackground(bytes), { type: 'image/jpeg', width: 8256, height: 5504 })
  assert.deepEqual(backgroundSize(8256, 5504), { w: 1600, h: 1067 })
  assert.deepEqual(backgroundSize(5504, 8256), { w: 1067, h: 1600 })
  assert.deepEqual(inspectBackground(webp(vp8l(8256, 5504))), {
    type: 'image/webp',
    width: 8256,
    height: 5504,
  })
  assert.throws(() => inspectBackground(jpeg(8256, 8256)), /6400 万/)
})
