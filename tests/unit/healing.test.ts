import assert from 'node:assert/strict'
import test from 'node:test'
import {
  applyHealing,
  findHealingSource,
  transformHealing,
  validHealing,
  type HealingStroke,
  type HealingPoint,
} from '../../src/engine/healing/index.ts'
import { brushMask } from '../../src/engine/healing/mask.ts'
import { containsPoint, clampReference } from '../../src/engine/healing/lasso.ts'
import { fit, layout, local, screen, zoomAround } from '../../src/features/healing/viewport.ts'

class Pixels {
  data: Uint8ClampedArray
  width: number
  height: number
  constructor(width: number, height: number) {
    this.width = width
    this.height = height
    this.data = new Uint8ClampedArray(width * height * 4)
  }
}
Object.assign(globalThis, { ImageData: Pixels })
function make(width: number, height: number, sample: (x: number, y: number) => number[]) {
  const image = new ImageData(width, height)
  for (let y = 0, i = 0; y < height; y++)
    for (let x = 0; x < width; x++, i += 4) image.data.set(sample(x, y), i)
  return image
}
const at = (p: ImageData, x: number, y: number) =>
  Array.from(p.data.subarray((x + y * p.width) * 4, (x + y * p.width + 1) * 4))
const point = (x: number, y: number, width = 144, height = 72): HealingPoint => ({
  x: (x + 0.5) / width,
  y: (y + 0.5) / height,
})
const raw = make(144, 72, (x, y) => [x, y, x + y, 255])
test('圈选修补支持凹多边形，沿边缘向内羽化，选区外和采样区不变', () => {
  const rawPoints = [
    [87, 24],
    [115, 24],
    [115, 33],
    [103, 33],
    [103, 46],
    [87, 46],
  ]
  const points = rawPoints.map(([x, y]) => ({ x: x / 144, y: y / 72 }))
  const image = make(144, 72, (x, y) => [112 + (x === 23 && y === 29 ? 45 : 0), 159, 186, 255])
  const selection: HealingStroke = {
    mode: 'patch',
    lasso: true,
    points,
    radius: 0.02,
    opacity: 1,
    feather: 0,
    source: { x: 17 / 144, y: 24 / 72 },
  }
  assert.ok(validHealing([selection]))
  assert.equal(validHealing([{ ...selection, mode: 'clone' }]), false)
  assert.equal(validHealing([{ ...selection, points: points.slice(0, 2) }]), false)
  assert.equal(validHealing([{ ...selection, lasso: 1 }]), false)
  assert.ok(containsPoint(points, point(92, 39)))
  assert.equal(containsPoint(points, point(109, 39)), false)
  const shifted = clampReference(points, { x: 1, y: 1 })
  assert.ok(Math.abs(shifted.x - (1 - 28 / 144)) < 1e-12)
  assert.ok(Math.abs(shifted.y - (1 - 22 / 72)) < 1e-12)
  const mask = brushMask(image, { ...selection, feather: 1 })
  const ink = (x: number, y: number) => mask.ink[(y - mask.y) * mask.w + x - mask.x]
  assert.ok(ink(87, 34) > 0 && ink(87, 34) < ink(94, 34))
  assert.equal(ink(86, 34), 0)
  assert.equal(ink(109, 39), 0)
  const result = applyHealing(image, [selection])
  assert.deepEqual(at(result, 93, 29), [157, 159, 186, 255])
  assert.deepEqual(at(result, 23, 29), at(image, 23, 29))
  const turn = make(72, 144, (x, y) => at(image, y, 71 - x))
  const expected = make(72, 144, (x, y) => at(result, y, 71 - x))
  assert.deepEqual(applyHealing(turn, transformHealing([selection], true)).data, expected.data)
})

test('画布缩放围绕指针，100% 对齐设备像素，移动时限制到实际边界', () => {
  const image = { width: 6000, height: 4000 },
    area = { width: 880, height: 620 }
  const initial = layout(image, area, fit, 2)
  assert.ok(initial.width < area.width && initial.height < area.height)
  const anchor = { x: 0.4, y: 0.65 }
  const zoom = layout(image, area, zoomAround(initial, 2, 1, anchor), 2)
  assert.equal(zoom.width * 2, image.width)
  const before = screen(anchor, initial),
    after = screen(anchor, zoom)
  assert.ok(Math.hypot(before.x - after.x, before.y - after.y) < 0.0001)
  assert.deepEqual(local(after, zoom), anchor)
  const moved = layout(image, area, { center: { x: 1, y: -3 }, zoom: 2 }, 2)
  assert.equal(moved.x, area.width - image.width)
  assert.equal(moved.y, 0)
  assert.deepEqual(zoomAround(moved, 2, 0), fit)
})
const stroke: HealingStroke = {
  mode: 'clone',
  points: [point(100, 31)],
  source: point(21, 14),
  radius: 7 / 72,
  feather: 0,
  opacity: 1,
}

test('图章按顺序取样，原片、参数只读。重叠不重复涂抹，透明度只生效一次', () => {
  const before = raw.data.slice()
  const s = structuredClone(stroke)
  s.points.push(point(116, 31), point(100, 31))
  const first = applyHealing(raw, [s])
  assert.deepEqual(at(first, 100, 31), at(raw, 21, 14))
  assert.deepEqual(at(first, 116, 31), at(raw, 37, 14))
  const second = { ...stroke, source: point(116, 31), points: [point(53, 36)] }
  const result = applyHealing(raw, [s, second])
  assert.deepEqual(at(result, 53, 36), at(raw, 37, 14))
  assert.deepEqual(at(result, 100, 39), at(raw, 100, 39))
  const faded = applyHealing(raw, [{ ...s, opacity: 0.5 }])
  assert.deepEqual(at(faded, 100, 31), [60, 22, 83, 255])
  const feathered = applyHealing(raw, [{ ...s, feather: 0.8 }])
  assert.equal(at(feathered, 100, 31)[0], 21)
  assert.ok(at(feathered, 100, 37)[0] > 80 && at(feathered, 100, 37)[0] < 100)
  assert.deepEqual(raw.data, before)
  assert.deepEqual(s.points, [point(100, 31), point(116, 31), point(100, 31)])
  assert.equal(applyHealing(raw, []), raw)
  assert.equal(applyHealing(raw, [{ ...s, opacity: 0 }]), raw)
})

test('图章源与目标相交时四个方向及亚像素采样均无拖影', () => {
  const pattern = make(144, 72, (x, y) => [(x * 53 + y * 19) % 255, (x * 11 + y * 23) % 255, x + y, 255])
  for (const dx of [-2, -0.25, 0, 0.25, 2])
    for (const dy of [-2, -0.25, 0, 0.25, 2]) {
      const output = applyHealing(pattern, [
        { ...stroke, points: [point(73, 35)], source: point(73 + dx, 35 + dy) },
      ])
      for (let x = 68; x <= 78; x++)
        for (let y = 31; y <= 39; y++) {
          const ix = Math.floor(x + dx),
            iy = Math.floor(y + dy)
          const fx = x + dx - ix,
            fy = y + dy - iy
          for (let c = 0; c < 3; c++) {
            const expected =
              (1 - fx) * (1 - fy) * at(pattern, ix, iy)[c] +
              fx * (1 - fy) * at(pattern, ix + 1, iy)[c] +
              (1 - fx) * fy * at(pattern, ix, iy + 1)[c] +
              fx * fy * at(pattern, ix + 1, iy + 1)[c]
            assert.ok(Math.abs(at(output, x, y)[c] - expected) < 0.51)
          }
        }
    }
})

test('透明像素和越界采样不带入隐藏 RGB，整个处理保持目标 alpha', () => {
  const image = make(144, 72, (x, y) =>
    x === 21
      ? [255, 0, 0, 0]
      : x === 100 && y === 32
        ? [1, 2, 3, 0]
        : x > 71
          ? [0, 0, 0, 170]
          : [0, 240, 0, 255],
  )
  const mixed = applyHealing(image, [{ ...stroke, source: point(21.5, 14) }])
  assert.deepEqual(at(mixed, 100, 31), [0, 120, 0, 170])
  assert.deepEqual(at(mixed, 100, 32), at(image, 100, 32))
  const outside = applyHealing(image, [{ ...stroke, source: point(1, 1) }])
  assert.deepEqual(at(outside, 98, 31), at(image, 98, 31))
  const transparent = make(36, 41, () => [55, 42, 91, 0])
  assert.deepEqual(
    applyHealing(transparent, [{ ...stroke, mode: 'remove', source: undefined }]).data,
    transparent.data,
  )
  for (let i = 3; i < image.data.length; i += 4) assert.equal(mixed.data[i], image.data[i])
})

test('修补保留取样纹理并匹配周边明暗，图章直接复制样本', () => {
  const image = make(144, 72, (x, y) => {
    const v = x < 70 ? 92 + (x === 21 && y === 14 ? 22 : 0) : Math.hypot(x - 100, y - 31) < 5 ? 32 : 154
    return [v, v + 5, v - 15, 255]
  })
  const pasted = applyHealing(image, [stroke])
  const result = applyHealing(image, [{ ...stroke, mode: 'patch' }])
  assert.deepEqual(at(pasted, 100, 31), [114, 119, 99, 255])
  assert.deepEqual(at(result, 100, 31), [176, 181, 161, 255])
  assert.deepEqual(at(result, 101, 31), [154, 159, 139, 255])
  assert.deepEqual(at(result, 110, 31), at(image, 110, 31))
})

test('智能消除选取连贯的纹理，保留横穿涂抹区的线条', () => {
  const background = (x: number, y: number) =>
    y >= 30 && y <= 32 ? [35, 65, 78, 255] : [128 + (x % 3) * 3, 165, 179, 255]
  const image = make(144, 72, (x, y) =>
    Math.hypot(x - 100, y - 31) < 6 ? [241, 8, 8, 255] : background(x, y),
  )
  const brush: HealingStroke = { ...stroke, mode: 'remove', source: undefined }
  const donor = findHealingSource(image, brush)!
  assert.ok(donor)
  assert.deepEqual(findHealingSource(image, brush), donor)
  const other = findHealingSource(image, brush, donor)!
  assert.ok(other)
  assert.notDeepEqual(other, donor)
  const third = findHealingSource(image, brush, [donor, other])
  assert.ok(third)
  assert.notDeepEqual(third, other)
  assert.notDeepEqual(third, donor)
  const auto = applyHealing(image, [brush])
  const fixed = applyHealing(image, [{ ...brush, source: donor }])
  assert.deepEqual(auto.data, fixed.data)
  for (let y = 0; y < 72; y++)
    for (let x = 0; x < 144; x++) assert.deepEqual(at(auto, x, y), background(x, y))
})

test('大范围或无可用样本时，从涂抹边界补色。整图没有边界时保留原值', () => {
  const image = make(72, 72, (x, y) =>
    Math.hypot(x - 36, y - 36) < 14 ? [227, 5, 4, 255] : [110, 123, 134, 255],
  )
  const cover: HealingStroke = {
    mode: 'remove',
    points: [point(36, 36, 72)],
    radius: 0.32,
    opacity: 1,
    feather: 0.15,
  }
  assert.equal(findHealingSource(image, cover), undefined)
  const result = applyHealing(image, [cover])
  for (let i = 0; i < result.data.length; i += 4)
    assert.deepEqual([...result.data.subarray(i, i + 4)], [110, 123, 134, 255])
  const tiny = make(1, 1, () => [9, 34, 21, 255])
  assert.deepEqual(applyHealing(tiny, [cover]).data, tiny.data)
})

test('连续细笔划使用胶囊距离，疏密路径、横竖图、旋转与翻转对齐', () => {
  const s = {
    ...stroke,
    points: [point(24, 8), point(96, 56)],
    source: point(16, 12),
    radius: 1.7 / 72,
    feather: 0.65,
  }
  const dense = { ...s, points: [s.points[0], point(48, 24), point(72, 40), s.points[1]] }
  const output = applyHealing(raw, [s])
  assert.deepEqual(output.data, applyHealing(raw, [dense]).data)
  const mask = brushMask(raw, s)
  for (let k = 0; k <= 24; k++) {
    const x = 24 + 3 * k,
      y = 8 + 2 * k
    assert.equal(mask.ink[(y - mask.y) * mask.w + x - mask.x], 255)
  }
  function orient(img: ImageData, rotate: boolean) {
    return rotate
      ? make(img.height, img.width, (x, y) => at(img, y, img.height - 1 - x))
      : make(img.width, img.height, (x, y) => at(img, img.width - 1 - x, y))
  }
  for (const rotate of [false, true]) {
    const image = orient(raw, rotate),
      next = transformHealing([s], rotate)
    assert.ok(validHealing(next))
    assert.deepEqual(applyHealing(image, next).data, orient(output, rotate).data)
    assert.equal(next[0].radius, s.radius)
  }
  const large = make(288, 144, (x, y) => [x % 255, y, 0, 255])
  const remake = applyHealing(large, [s])
  assert.deepEqual(at(remake, 120, 64), at(large, 104, 72))
})

test('项目数据验证拒绝非法模式、未知字段、缺失样本、超范围值及过长笔划', () => {
  assert.ok(validHealing([]))
  assert.ok(validHealing([stroke, { ...stroke, mode: 'remove', source: null }]))
  assert.ok(validHealing(JSON.parse(JSON.stringify([stroke]))))
  for (const bad of [
    null,
    {},
    [null],
    Array(513).fill(stroke),
    ...[
      { mode: 'unknown' },
      { opacity: NaN },
      { x: 1 },
      { radius: 0 },
      { radius: 5 },
      { feather: -1 },
      { source: undefined },
      { source: null },
      { source: { x: 0, y: 2 } },
      { points: [] },
      { points: Array(2049).fill(point(23, 2)) },
      { points: [{ x: 0, y: 0, extra: 2 }] },
      { points: [{ x: 0, y: Infinity }] },
      { pixels: 'photo' },
    ].map((part) => [{ ...stroke, ...part }]),
  ]) {
    assert.equal(validHealing(bad), false)
  }
})

test('自动取样不把另一处孤立污点搬到干净墙面，边角不引入黑边', () => {
  const brush: HealingStroke = {
    mode: 'remove',
    radius: 0.1,
    feather: 0.15,
    opacity: 1,
    points: [point(32, 32, 72)],
  }
  const clean = make(72, 72, () => [210, 206, 200, 255])
  const donor = findHealingSource(clean, brush)!
  const spot = { x: Math.floor(72 * donor.x), y: Math.floor(72 * donor.y) }
  const scene = make(72, 72, (x, y) =>
    Math.hypot(x - spot.x, y - spot.y) < 3 || Math.hypot(x - 32, y - 32) < 4 || (x < 4 && y < 4)
      ? [3, 2, 8, 255]
      : [210, 206, 200, 255],
  )
  const result = applyHealing(scene, [brush, { ...brush, points: [point(0, 0, 72)] }])
  for (const [x, y] of [
    [32, 32],
    [0, 0],
    [2, 2],
  ])
    assert.deepEqual(at(result, x, y), [210, 206, 200, 255])
  assert.deepEqual(at(result, spot.x, spot.y), [3, 2, 8, 255])
})

test('2400 万像素整图按归一化笔画回放，边界以外及原始缓冲区不变', () => {
  const width = 6000,
    height = 4000
  const input = new ImageData(width, height)
  input.data.fill(255)
  for (const [cx, cy] of [
    [550, 700],
    [2140, 3600],
    [4800, 580],
  ]) {
    for (let y = cy - 20; y <= cy + 20; y++) {
      for (let x = cx - 20; x <= cx + 20; x++) input.data.set([44, 57, 89, 255], 4 * (x + width * y))
    }
  }
  const p = (x: number, y: number) => point(x, y, width, height)
  const common = { radius: 0.024, opacity: 1, feather: 0.22 }
  const result = applyHealing(input, [
    { ...common, mode: 'clone', source: p(550, 700), points: [p(1450, 830), p(1530, 830)] },
    { ...common, mode: 'patch', source: p(2760, 3600), points: [p(2140, 3600)] },
    { ...common, mode: 'remove', points: [p(4800, 580), p(4800, 660)] },
  ])
  assert.deepEqual(at(result, 1450, 830), [44, 57, 89, 255])
  assert.deepEqual(at(result, 550, 700), at(input, 550, 700))
  for (const [x, y] of [
    [2140, 3600],
    [4800, 580],
  ]) {
    assert.deepEqual(at(input, x, y), [44, 57, 89, 255])
    assert.deepEqual(at(result, x, y), [255, 255, 255, 255])
  }
  assert.deepEqual(at(result, 5999, 3999), at(input, 5999, 3999))
})
