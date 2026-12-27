import assert from 'node:assert/strict'
import test from 'node:test'
import {
  chooseAspect,
  current,
  custom,
  free,
  groups,
  original,
  parseDimension,
  ratioFor,
  swapAspect,
} from '../../src/features/editor/canvas/aspects.ts'
import {
  centered,
  dragCrop,
  drawCrop,
  full,
  guideLines,
  handles,
  move,
  reshape,
} from '../../src/features/editor/canvas/crop.ts'
import type { Crop } from '../../src/core/model'

const landscape = { w: 6000, h: 4000 }
const portrait = { w: 2560, h: 3840 }
const close = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-8, a + ' ≠ ' + b)
const dx = (crop: Crop) => crop.x + crop.w / 2
const dy = (crop: Crop) => crop.y + crop.h / 2
function bounded(crop: Crop) {
  assert.ok(crop.x >= 0 && crop.y >= 0 && crop.w > 0 && crop.h > 0)
  assert.ok(crop.x + crop.w <= 1 + 1e-10 && crop.y + crop.h <= 1 + 1e-10)
}

test('横竖原片所有摄影、证件和冲印预设按物理尺寸锁定，横竖互换两次不漂移', () => {
  for (const photo of [landscape, portrait, { w: 72, h: 72 }]) {
    const source = chooseAspect(original, photo, full)
    close(ratioFor(source, photo), 1)
    assert.equal(ratioFor(chooseAspect(free, photo, full), photo), 0)
    for (const group of groups)
      for (const [key, w, h] of group.choices) {
        const selected = chooseAspect(key, photo, full)
        const ratio = ratioFor(selected, photo)
        const first = reshape(full, ratio, photo)
        bounded(first)
        close((first.w * photo.w) / (first.h * photo.h), w / h)
        close(Math.max(first.w, first.h), 1)
        const reverse = swapAspect(selected, photo, first)
        const second = reshape(full, ratioFor(reverse, photo), photo)
        bounded(second)
        close((second.w * photo.w) / (second.h * photo.h), h / w)
        close(ratioFor(swapAspect(reverse, photo, second), photo), ratio)
      }
  }
})

test('八个拖动手柄支持锁定、对边锚点、中心缩放和极限越界，原裁剪数据保持不变', () => {
  const start = Object.freeze({ x: 0.17, y: 0.21, w: 0.48, h: 0.39 })
  for (const photo of [landscape, portrait]) {
    const frame = { w: photo.w / 5, h: photo.h / 5 }
    for (const edge of handles)
      for (const ratio of [0, start.w / start.h]) {
        for (const fromCenter of [false, true])
          for (const x of [-2, -0.07, 0, 0.12, 3])
            for (const y of [-2, -0.07, 0, 0.17, 3]) {
              const box = dragCrop(start, edge, { x, y }, ratio, frame, photo, fromCenter)
              bounded(box)
              if (ratio) close(box.w / box.h, ratio)
              if (fromCenter || (!edge.includes('e') && !edge.includes('w'))) close(dx(box), dx(start))
              else if (edge.includes('e')) close(box.x, start.x)
              else close(box.x + box.w, start.x + start.w)
              if (fromCenter || (!edge.includes('n') && !edge.includes('s'))) close(dy(box), dy(start))
              else if (edge.includes('s')) close(box.y, start.y)
              else close(box.y + box.h, start.y + start.h)
              assert.ok(box.w * frame.w >= 28 - 1e-8)
              assert.ok(box.h * frame.h >= 28 - 1e-8)
            }
      }
  }
})

test('自定义比例支持小数和全角数字，无效值及不满一像素的比例禁止应用', () => {
  const a = chooseAspect(custom, landscape, full)
  close(parseDimension('３．５'), 3.5)
  close(parseDimension('0,25'), 0.25)
  close(ratioFor({ ...a, w: '3.5', h: '4.5' }, landscape), ((3.5 / 4.5) * 2) / 3)
  for (const text of ['', '0', '0.0', '-1', '2e4', '+5', 'Infinity', '0.1234', '0x10', '3:2', '4,5.6']) {
    assert.equal(ratioFor({ ...a, w: text }, landscape), 0)
  }
  assert.equal(ratioFor({ ...a, w: '6001', h: '1' }, landscape), 0)
  assert.equal(ratioFor({ ...a, w: '1', h: '4001' }, landscape), 0)
})

test('已有裁剪框锁定后保持构图，换比例复用最近手工选框，移动和选框外重画受原图边界约束', () => {
  const old = { x: 0.35, y: 0.33, w: 0.23, h: 0.27 }
  const selected = chooseAspect(current, landscape, old)
  assert.equal(reshape(old, ratioFor(selected, landscape), landscape), old)
  const box = reshape(old, 1.5, landscape)
  close(dx(box), dx(old))
  close(dy(box), dy(old))
  close(box.w * box.h, old.w * old.h)
  close(dx(centered(old)), 0.5)
  close(dy(centered(old)), 0.5)
  const edge = move(old, { x: -1, y: 2 })
  close(edge.x, 0)
  close(edge.y + edge.h, 1)
  for (const x of [-1, 1])
    for (const y of [-1, 1]) {
      const selected = drawCrop({ x: 0.37, y: 0.6 }, { x, y }, 0.75, { w: 900, h: 600 }, landscape)
      assert.ok(selected)
      bounded(selected)
      close(selected.w / selected.h, 0.75)
      close(selected.x + (x < 0 ? selected.w : 0), 0.37)
      close(selected.y + (y < 0 ? selected.h : 0), 0.6)
    }
  assert.equal(
    drawCrop({ x: 0.4, y: 0.6 }, { x: 0.002, y: 0.02 }, 0, { w: 900, h: 600 }, landscape),
    undefined,
  )
})

test('构图线保持真实三分、黄金分割和四角 45 度线，方形对角线不重复绘制', () => {
  assert.deepEqual(guideLines('off', 900, 600), [])
  close(guideLines('thirds', 900, 600)[0][0], 300)
  const golden = guideLines('golden', 900, 600)
  close(golden[0][0] / 900, 0.381966011)
  close(golden[1][0] + golden[0][0], 900)
  for (const [w, h] of [
    [900, 600],
    [600, 900],
    [900, 900],
  ]) {
    const lines = guideLines('diagonal', w, h)
    assert.equal(lines.length, w === h ? 2 : 4)
    for (const [x, y, u, v] of lines) close(Math.abs(x - u), Math.abs(y - v))
  }
})
