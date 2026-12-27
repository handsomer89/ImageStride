import assert from 'node:assert/strict'
import test from 'node:test'
import { entire, soften } from '../../src/engine/generation/geometry.ts'
import { emptyMarks, rasterize, updateMarks } from '../../src/engine/generation/marks.ts'
import { clipPatch, stampLayout, type PatchMask } from '../../src/engine/generation/patch.ts'
import { limitPatchSelection } from '../../src/features/generation/patchSelection.ts'

const shape = (...alpha: number[]): PatchMask => ({
  width: alpha.length,
  height: 1,
  alpha: Uint8Array.from(alpha),
})

test('擦去多余物件后只缩小补片覆盖，撤销和重做不改变候选原选区', () => {
  const base = { width: 48, height: 32, alpha: new Uint8Array(48 * 32) }
  const initial = updateMarks(emptyMarks, {
    type: 'draw',
    mark: { mode: 'add', points: [{ x: 0.25, y: 0.5, r: 0.12 }] },
  })
  const pair = updateMarks(initial, {
    type: 'draw',
    mark: { mode: 'add', points: [{ x: 0.75, y: 0.5, r: 0.08 }] },
  })
  const saved = rasterize(base, pair.marks)
  const original = saved.alpha.slice()
  const erase = updateMarks(pair, {
    type: 'draw',
    mark: { mode: 'remove', points: [{ x: 0.75, y: 0.5, r: 0.17 }] },
  })
  const masked = rasterize(base, erase.marks, { base, marks: pair.marks, result: saved })
  const narrowed = limitPatchSelection(saved, masked)
  assert.equal(narrowed.state, 'trimmed')
  assert.equal(narrowed.mask, masked)
  assert.deepEqual(masked, rasterize(base, initial.marks))
  const undo = updateMarks(erase, { type: 'undo' })
  const restored = limitPatchSelection(saved, rasterize(base, undo.marks))
  assert.equal(restored.state, 'same')
  assert.equal(restored.mask, saved)
  const redo = updateMarks(undo, { type: 'redo' })
  assert.deepEqual(limitPatchSelection(saved, rasterize(base, redo.marks)), narrowed)
  assert.deepEqual(saved.alpha, original)
  for (const frame of [
    { width: 6040, height: 4032 },
    { width: 8256, height: 5504 },
  ]) {
    const before = stampLayout(saved, frame)
    const after = stampLayout(masked, frame)
    assert.equal(after.left, before.left)
    assert.ok(after.width < before.width / 2)
    assert.equal(after.reduced, false)
  }
})

test('硬边、半透明边与擦除孔在整图和图层上保持相同的像素覆盖', () => {
  const original = shape(0, 0, 120, 255, 255, 255, 255, 0, 0)
  const saved = limitPatchSelection(original, shape(0, 0, 90, 255, 0, 255, 80, 0, 0))
  const mask = saved.mask!
  const frame = { width: 90, height: 10 }
  const stamp = stampLayout(mask, frame)
  const pixels = (width: number, height: number) =>
    ({ width, height, data: new Uint8ClampedArray(width * height * 4).fill(255) }) as ImageData
  for (const feather of [0, 2]) {
    const whole = pixels(frame.width, frame.height)
    const layer = pixels(stamp.width, stamp.height)
    const soft = soften(mask.alpha, mask.width, mask.height, feather)
    clipPatch(whole, entire, mask, soft)
    clipPatch(layer, stamp.area, mask, soft)
    for (let x = 0; x < frame.width; x++) {
      const at = x - stamp.left
      const alpha = whole.data[x * 4 + 3]
      assert.equal(alpha, at >= 0 && at < stamp.width ? layer.data[at * 4 + 3] : 0)
      assert.ok(alpha <= mask.alpha[Math.floor(x / 10)])
      if (x >= 40 && x < 50) assert.equal(alpha, 0)
    }
    assert.ok(whole.data[34 * 4 + 3] > 0)
  }
})

test('超出原选区时标记扩大，预览只取交集，完全移开或擦空不计算图层边界', () => {
  const original = shape(0, 128, 255, 0)
  const moved = shape(255, 230, 90, 0)
  const clipped = limitPatchSelection(original, moved)
  assert.equal(clipped.state, 'expanded')
  assert.deepEqual(clipped.mask, shape(0, 128, 90, 0))
  assert.deepEqual(original, shape(0, 128, 255, 0))
  assert.deepEqual(moved, shape(255, 230, 90, 0))
  assert.deepEqual(limitPatchSelection(original, shape(255, 0, 0, 0)), { state: 'expanded', mask: undefined })
  for (const next of [undefined, shape(0, 0, 0, 0), shape(0, 20, 32, 0)]) {
    const erased = limitPatchSelection(original, next)
    assert.equal(erased.state, 'empty')
    assert.equal(erased.mask, undefined)
  }
  assert.equal(limitPatchSelection(original, shape(0, 255)).mask, undefined)
})
