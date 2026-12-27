import assert from 'node:assert/strict'
import test from 'node:test'
import { guardDefaults, reshape, type GuardEdit } from '../../src/engine/guard/index.ts'
import { coverageFor } from '../../src/engine/guard/coverage.ts'
import { revealBackground } from '../../src/engine/guard/reveal.ts'
import { pack, unpack } from '../../src/engine/masks/raster.ts'
import { backgroundDefaults } from '../../src/engine/masks/backdrop.ts'
import { portraitDefaults, type Point } from '../../src/engine/portrait/types.ts'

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

// The 40 × 40 confidence map covers 24 × 16 image pixels per sample,
// matching a 256-square model on a roughly 24 MP horizontal original.
const width = 960,
  height = 640
function distance(x: number, y: number, c: number) {
  const u = Math.abs(x - c)
  const face = 64 - Math.hypot(x - c, (y - 135) * 0.82)
  const neck = Math.min(32 - u, y - 172, 261 - y)
  const coat = Math.min(117 + 9 * Math.cos((y - 250) / 60) - u, y - 222 - 0.26 * u)
  return Math.max(face, neck, coat)
}
const silhouette = (x: number, y: number) => Math.max(distance(x, y, 330), distance(x, y, 630))

function stage() {
  const input = new ImageData(width, height)
  const people = new ImageData(width, height)
  const curtain = new ImageData(width, height)
  for (let y = 0, i = 0; y < height; y++)
    for (let x = 0; x < width; x++, i += 4) {
      const u = x - (x < 480 ? 330 : 630)
      const t =
        Math.sin(0.12 * x + 0.2 * Math.sin(y * 0.04)) * 22 +
        Math.sin(0.038 * x + y * 0.01) * 18 +
        Math.sin(y * 0.5 + x * 0.4) * 5
      const wall = [103 + t, 13 + 0.17 * t, 23 + 0.24 * t, 255]
      const weave = (x % 2 ? 4 : -4) + Math.sin(y * 0.1) * 5
      const white = x < 480 === (Math.abs(u) < 40 || y % 43 === 0)
      const front =
        y < 225
          ? [192 + weave, 134 + weave, 110, 255]
          : white
            ? [220 + weave, 212 + weave, 198 + weave, 255]
            : [26 + weave, 31 + weave, 39 + weave, 255]
      const inside = silhouette(x, y) >= 0
      curtain.data.set(wall, i)
      input.data.set(inside ? front : wall, i)
      if (inside) people.data.set(front, i)
    }
  return { input, people, curtain }
}
function selection(soft = true): GuardEdit {
  const mask = new Uint8Array(40 * 40)
  for (let y = 0, i = 0; y < 40; y++)
    for (let x = 0; x < 40; x++, i++) {
      const d = silhouette((x + 0.5) * 24 - 0.5, (y + 0.5) * 16 - 0.5)
      // Simulate uncertainty on both sides, including confidence floors well
      // outside the contour. The reference never receives this coarse map.
      const alpha = 255 * Math.min(1, Math.max(0, 0.5 + d / 48))
      mask[i] = !soft
        ? d >= 0
          ? 255
          : 0
        : Math.round(d > 0 ? Math.min(d > 60 ? 255 : 247, alpha) : Math.max(d > -60 ? 7 : 0, alpha))
    }
  return { ...guardDefaults, quality: 'semantic', matte: pack(40, 40, 1, mask) }
}
function points(size: number, center: number, entries: number[][]) {
  const result = Array<Point>(size)
  for (const [k, u, v] of entries) result[k] = { x: (u + center + 0.5) / width, y: (v + 0.5) / height }
  return result
}
const pose = [
  [7, 51, 123],
  [8, -51, 123],
  [11, 111, 258],
  [12, -111, 258],
  [13, 135, 409],
  [14, -135, 409],
  [15, 114, 581],
  [16, -114, 581],
  [23, 70, 552],
  [24, -70, 552],
]
const face = [
  [10, 0, 57],
  [152, 0, 213],
  [234, -64, 135],
  [454, 64, 135],
  [132, -58, 161],
  [361, 58, 161],
  [172, -43, 187],
  [397, 43, 187],
]
function shape(input: ImageData, scale: number, guard?: GuardEdit) {
  const params = {
    ...portraitDefaults,
    slimFace: 7 * scale,
    slimFaceRight: 7 * scale,
    jaw: 5 * scale,
    jawRight: 5 * scale,
    shoulderLift: 7 * scale,
    shoulderLiftRight: 7 * scale,
    neckWidth: 4 * scale,
    neckWidthRight: 4 * scale,
    arms: 6 * scale,
    armsRight: 6 * scale,
    slimBody: 4 * scale,
    waist: 4 * scale,
  }
  const faces = [330, 630].map((c) => ({ points: points(478, c, face), params }))
  const bodies = [330, 630].map((c) => ({ points: points(33, c, pose), params }))
  return reshape(input, faces, bodies, [], guard)
}
const picture = stage()
const brush = (dx: number) => [
  { x: 210 / width, y: 345 / height, r: 175 / width, dx: dx / width, dy: (dx * 0.23) / height },
]

test('无位移、极小收腰和轻触笔刷均保留原像素，软边不显示蒙版方格', () => {
  const { input } = picture
  const saved = input.data.slice()
  for (const guard of [selection(), selection(false)]) {
    assert.equal(shape(input, 0, guard), input)
    assert.deepEqual(shape(input, 1e-6, guard).data, saved)
    assert.deepEqual(reshape(input, [], [], brush(0.0001), guard).data, saved)
  }
  assert.deepEqual(input.data, saved)
})

test('双人低强度美型保留红幕纹理、窄白缝、深浅礼服和真实轮廓位移', () => {
  const { input, people, curtain } = picture
  const moved = shape(people, 1)
  const ordinary = shape(input, 1)
  function compare(result: ImageData) {
    const above = [0, 0, 0, 0]
    const peak = [0, 0, 0, 0]
    const counts = [0, 0, 0, 0]
    for (let i = 0; i < input.data.length; i += 4) {
      const a = moved.data[i + 3]
      const zone = a === 255 ? 1 : a ? 2 : people.data[i + 3] ? 3 : 0
      let d = 0
      for (let c = 0; c < 3; c++) {
        const oracle = (moved.data[i + c] * a + curtain.data[i + c] * (255 - a)) / 255
        d = Math.max(d, Math.round(Math.abs(result.data[i + c] - oracle)))
      }
      assert.equal(result.data[i + 3], 255)
      if (d > 1) above[zone]++
      peak[zone] = Math.max(peak[zone], d)
      counts[zone]++
    }
    return { above, peak, counts }
  }
  const open = compare(ordinary)
  assert.ok(open.above[0] > 22000 && open.counts[2] > 2300 && open.counts[3] > 0)
  const guarded = compare(shape(input, 1, selection()))
  assert.ok(guarded.above[0] < 100 && guarded.peak[0] <= 4)
  assert.ok(guarded.above[1] < 1200 && guarded.peak[1] <= 6)
  assert.ok(guarded.above[2] < 600 && guarded.peak[2] <= 8 && guarded.peak[3] <= 8)
  const binary = compare(shape(input, 1, selection(false)))
  assert.ok(binary.above[0] < 150 && binary.peak[0] < 6 && binary.peak[1] < 8)
})

test('亚像素移动误差随位移收敛，已知底板也不会在原位置裁掉深色或白色通道', () => {
  const guard = selection()
  const { input } = picture
  const known = { ...backgroundDefaults, mode: 'solid' as const, matte: guard.matte, color: '#d2eaff' }
  for (const plate of [undefined, known]) {
    const moved = reshape(input, [], [], brush(0.004), guard, plate)
    let peak = 0
    for (let i = 0; i < input.data.length; i++) peak = Math.max(peak, Math.abs(moved.data[i] - input.data[i]))
    assert.ok(peak <= 2, '极小位移的最大通道变化 ' + peak)
  }
})

test('软边处将保护力度降到近零时连续回到未保护的采样', () => {
  const { input } = picture
  const stroke = brush(2.5)
  const expected = reshape(input, [], [], stroke)
  const guard = selection()
  const near = reshape(input, [], [], stroke, { ...guard, strength: 0.00001 })
  assert.deepEqual(near.data, expected.data)
  const one = reshape(input, [], [], stroke, { ...guard, strength: 1 })
  let peak = 0
  for (let i = 0; i < expected.data.length; i++)
    peak = Math.max(peak, Math.abs(one.data[i] - expected.data[i]))
  assert.ok(peak <= 2)
})

test('低置信背景的明暗细线保持定位，换方向和跨缓存行均不改变采样', () => {
  const { input } = picture
  const matte = pack(40, 40, 1, new Uint8Array(1600).fill(7))
  const guard = { ...selection(), matte }
  assert.deepEqual(reshape(input, [], [], brush(12), guard).data, input.data)
  const map = selection().matte
  const read = () => coverageFor(input, map, unpack(map), true)
  const alpha = read()
  const test = [
    [205, 305],
    [206.5, 332.75],
    [333, 337],
    [461, 369],
    [205, 305],
  ]
  for (const [x, y] of test) assert.equal(alpha(x, y), read()(x, y))
})

test('粗蒙版可见区域按原始像素相位取样，同一格不会反复返回中心色', () => {
  const { curtain } = picture
  const mask = new Uint8Array(1600)
  const map = pack(40, 40, 1, mask)
  const read = revealBackground(curtain, map, mask, () => 0)
  const result = new Float64Array(3)
  for (let y = 80; y < 96; y++)
    for (let x = 24; x < 48; x++) {
      const i = (y * width + x) * 4
      assert.equal(read(x, y, result), true)
      assert.deepEqual([...result], [...curtain.data.subarray(i, i + 3)])
    }
})
