import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  applyCurves,
  curveLut,
  orderedPoints,
  scaledCurves,
  type Curves,
  type CurvePoint,
} from '../../src/engine/curves.ts'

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

test('未调整和对角线曲线均返回原图', () => {
  const image = new ImageData(1, 1)
  assert.equal(applyCurves(image, {}), image)
  assert.equal(
    applyCurves(image, {
      rgb: [
        [0, 0],
        [61, 61],
        [255, 255],
      ],
    }),
    image,
  )
  assert.equal(applyCurves(image, { blue: [[23, 72]] }), image)
})

test('非等距节点、局部峰谷和平台之间不产生过冲', () => {
  const nodes: CurvePoint[] = [
    [2, 4],
    [3, 204],
    [7, 210],
    [110, 210],
    [137, 34],
    [230, 192],
  ]
  const lut = curveLut(nodes)
  for (const [x, y] of nodes) assert.equal(lut[x], y)
  for (let i = 1; i < nodes.length; i++) {
    const [x1, y1] = nodes[i]
    const [x0, y0] = nodes[i - 1]
    for (let x = x0; x < x1; x++) {
      if (y1 >= y0) assert.ok(lut[x + 1] >= lut[x])
      else assert.ok(lut[x + 1] <= lut[x])
    }
  }
  assert.equal(lut[0], 4)
  assert.equal(lut[255], 192)
  assert.ok(
    curveLut([
      [0, 0],
      [128, 192],
      [255, 255],
    ])[64] > 96,
  )
})

test('排序、越界和输入冲突处理不修改预设', () => {
  const points: CurvePoint[] = [
    [256, 276],
    [13.1, 4],
    [13, 10],
    [-3, -8],
  ]
  const before = structuredClone(points)
  assert.deepEqual(orderedPoints(points), [
    [0, 0],
    [13, 10],
    [255, 255],
  ])
  assert.deepEqual(points, before)
})

test('先应用 RGB 主曲线，再执行单色通道，保留透明像素和源图', () => {
  const image = new ImageData(2, 1)
  image.data.set([16, 35, 51, 128, 40, 50, 60, 0])
  const before = image.data.slice()
  const result = applyCurves(image, {
    rgb: [
      [0, 255],
      [255, 0],
    ],
    red: [
      [0, 42],
      [239, 100],
      [255, 255],
    ],
    blue: [
      [0, 0],
      [204, 128],
      [255, 255],
    ],
  })
  assert.deepEqual(Array.from(result.data), [100, 220, 128, 128, 40, 50, 60, 0])
  assert.deepEqual(image.data, before)
})

test('预设强度按相对于对角线的偏移缩放，且保持调整前的曲线', () => {
  const curves: Curves = {
    green: [
      [20, 60],
      [100, 200],
      [245, 205],
    ],
  }
  const original = structuredClone(curves)
  assert.equal(scaledCurves(curves, 0), undefined)
  assert.equal(scaledCurves(curves, 100), curves)
  assert.deepEqual(scaledCurves(curves, 50), {
    green: [
      [0, 30],
      [20, 40],
      [100, 150],
      [245, 225],
      [255, 230],
    ],
  })
  assert.deepEqual(curves, original)
})
