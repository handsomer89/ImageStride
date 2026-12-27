import assert from 'node:assert/strict'
import test from 'node:test'
import { applyLighting, estimateLighting } from '../../src/engine/generation/lightTransfer.ts'

function tile(width: number, height: number, color: (x: number, y: number) => number[]): ImageData {
  const data = new Uint8ClampedArray(width * height * 4)
  for (let y = 0, p = 0; y < height; y++) for (let x = 0; x < width; x++, p += 4) data.set(color(x, y), p)
  return { width, height, data } as ImageData
}
const estimate = (original: ImageData, result: ImageData) =>
  estimateLighting(new Uint8Array(original.data.buffer), result.data, original)

test('只转移低频明暗和色温，原片的细纹和透明度保留，模型输出的高频条纹不进入成片', () => {
  const tone = (x: number) => 96 + 8 * Math.floor(x / 16)
  const source = tile(160, 96, (x) => [tone(x), tone(x) - 10, tone(x) - 20, 255])
  const result = tile(160, 96, (x) => {
    const v = tone(x) + (x % 2 ? -21 : 21)
    return [v + 16, v, v - 16, 255]
  })
  const map = estimate(source, result)!
  assert.ok(map.delta.length <= 20 * 20 * 3)
  const texture = (x: number, y: number) => {
    const t = (x + y) % 2 ? 24 : -24
    return [120 + t, 108 + t, 82 + t, [255, 170, 0][x % 3]]
  }
  for (const strength of [0, 50, 100]) {
    const frame = tile(113, 83, texture)
    const expected = tile(113, 83, (x, y) => {
      const [r, g, b, a] = texture(x, y)
      const k = a ? strength / 100 : 0
      return [r + 16 * k, g + 10 * k, b + 4 * k, a]
    })
    applyLighting(frame, map, frame, 0, 0, strength)
    assert.deepEqual(frame.data, expected.data)
  }
})

test('小面积错位的边线、异色块和孤立的高光不会形成重影', () => {
  const source = tile(160, 96, () => [100, 100, 100, 255])
  const result = tile(160, 96, (x, y) => {
    if (x === 46 && y > 26 && y < 58) return [45, 45, 45, 255]
    if (x > 84 && x < 96 && y > 57 && y < 68) return [146, 22, 49, 255]
    if (x === 120 && y === 11) return [252, 248, 242, 255]
    return [100, 100, 100, 255]
  })
  assert.ok(estimate(source, result)!.delta.every((d) => d === 0))
})

test('横向和纵向光照变化按整幅像素中心定位，任意切块逐字节一致', () => {
  const source = tile(160, 96, () => [128, 128, 128, 255])
  const result = tile(160, 96, (x, y) => {
    const v = 128 + (x - 80) / 3 + (y - 48) / 4
    return [v + 8, v, v - 8, 255]
  })
  const map = estimate(source, result)!
  const grey = () => [128, 128, 128, 255]
  const frame = tile(251, 337, grey)
  applyLighting(frame, map, frame, 0, 0, 100)
  const at = (x: number, y: number) => frame.data[4 * (y * frame.width + x) + 1]
  assert.ok(at(250, 0) - at(0, 0) > 38 && at(0, 336) - at(0, 0) > 15)
  for (let x = 1; x < frame.width; x++) assert.ok(Math.abs(at(x, 100) - at(x - 1, 100)) <= 1)
  for (let y = 0; y < frame.height; y += 51)
    for (let x = 0; x < frame.width; x += 65) {
      const part = tile(Math.min(65, frame.width - x), Math.min(51, frame.height - y), grey)
      applyLighting(part, map, frame, x, y, 100)
      const row = part.width * 4
      for (let i = 0; i < part.height; i++) {
        const start = 4 * (frame.width * (y + i) + x)
        assert.deepEqual(part.data.subarray(i * row, (i + 1) * row), frame.data.subarray(start, start + row))
      }
    }
  const corner = tile(16, 4, grey)
  applyLighting(corner, map, { width: 8256, height: 5504 }, 8240, 5500, 100)
  assert.equal(corner.data[1], at(250, 336))
})

test('限制单通道偏移并保护黑白端点', () => {
  const source = tile(12, 8, () => [112, 114, 109, 255])
  const target = tile(12, 8, () => [206, 162, 148, 255])
  const map = estimate(source, target)!
  const tones = [
    [0, 0, 0, 255],
    [255, 255, 255, 255],
    [120, 120, 120, 255],
    [250, 190, 40, 255],
  ]
  const frame = tile(4, 1, (x) => tones[x])
  applyLighting(frame, map, frame, 0, 0, 100)
  assert.deepEqual([...frame.data.slice(0, 8)], [0, 0, 0, 255, 255, 255, 255, 255])
  assert.ok(frame.data[8] > 150 && frame.data[8] <= 188)
  assert.ok(frame.data[12] > 250 && frame.data[12] < 255)
})

test('不匹配、反相、丢失结构、透明或完全剪切的生成结果拒绝估计', () => {
  const stripe = (x: number) => (x < 32 ? [85, 85, 85, 255] : [155, 155, 155, 255])
  const source = tile(64, 32, stripe)
  assert.equal(estimate(source, tile(64, 31, stripe)), undefined)
  assert.equal(
    estimate(
      source,
      tile(64, 32, (x) => stripe(63 - x)),
    ),
    undefined,
  )
  for (const color of [
    [120, 120, 120, 255],
    [150, 120, 120, 0],
    [255, 255, 255, 255],
    [0, 0, 0, 255],
  ])
    assert.equal(
      estimate(
        source,
        tile(64, 32, () => color),
      ),
      undefined,
    )
  const empty = { width: 0, height: 0 }
  assert.equal(estimateLighting(new Uint8Array(), new Uint8ClampedArray(), empty), undefined)
})
