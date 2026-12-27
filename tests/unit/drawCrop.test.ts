import assert from 'node:assert/strict'
import test from 'node:test'
import { drawCrop } from '../../src/engine/generation/framing.ts'
import { diffusionSize } from '../../src/engine/generation/geometry.ts'
import { ratios, type Workflow } from '../../src/engine/generation/workflow.ts'

test('文生图对齐采样网格后居中裁出精确比例，正方形和已符合比例的图不变', () => {
  assert.deepEqual(drawCrop({ width: 1568, height: 1056 }, '3:2'), { x: 1, y: 6, width: 1566, height: 1044 })
  assert.deepEqual(drawCrop({ width: 736, height: 1280 }, '9:16'), { x: 8, y: 0, width: 720, height: 1280 })
  assert.deepEqual(drawCrop({ width: 1367, height: 2048 }, '2:3'), { x: 1, y: 1, width: 1364, height: 2046 })
  assert.deepEqual(drawCrop({ width: 1024, height: 1024 }, '1:1'), { x: 0, y: 0, width: 1024, height: 1024 })
  assert.deepEqual(drawCrop({ width: 1280, height: 720 }, '16:9'), { x: 0, y: 0, width: 1280, height: 720 })
})

test('所有文生图档位均保留最大整数画幅，两边裁量相差至多一个像素', () => {
  for (const aspect of Object.keys(ratios) as Workflow['aspect'][]) {
    const [w, h] = aspect.split(':').map(Number)
    for (const resolution of [512, 768, 1024, 1280, 1536]) {
      const input = Object.freeze(diffusionSize(ratios[aspect], resolution))
      const { x, y, width, height } = drawCrop(input, aspect)
      assert.ok([x, y, width, height].every(Number.isSafeInteger))
      assert.ok(x >= 0 && y >= 0 && width > 0 && height > 0)
      assert.ok(x + width <= input.width && y + height <= input.height)
      assert.equal(width * h, height * w)
      assert.ok(width + w > input.width || height + h > input.height)
      assert.ok(Math.abs(input.width - width - 2 * x) <= 1)
      assert.ok(Math.abs(input.height - height - 2 * y) <= 1)
    }
  }
})

test('拒绝无效的采样尺寸和无法在原像素内满足的画幅', () => {
  assert.throws(() => drawCrop({ width: 15, height: 9 }, '16:9'), /太小/)
  assert.throws(() => drawCrop({ width: 160.5, height: 90 }, '16:9'), /无效/)
  assert.throws(() => drawCrop({ width: 160, height: 90 }, '0:0' as Workflow['aspect']), /无效/)
})
