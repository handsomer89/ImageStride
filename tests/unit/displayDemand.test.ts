import assert from 'node:assert/strict'
import test from 'node:test'
import { displayDemand, rawFitDemand, workingEdge } from '../../src/engine/displayDemand.ts'
import { blank } from '../../src/core/model.ts'
import { visiblePixels } from '../../src/features/editor/pixelWindow.ts'

test('crop, fractional DPR, zoom and side by side views request enough physical pixels', () => {
  for (const dpr of [1, 1.25, 1.5, 2, 3]) {
    for (const zoom of [0.5, 1, 1.3, 3]) {
      for (const w of [600, 1200]) {
        const tile = visiblePixels({ x: 0, y: 0, w: w * zoom, h: 669 * zoom }, { w, h: 680 }, dpr)
        const edge = displayDemand(tile.imageWidth, tile.imageHeight, 0.52, 0.4)
        assert.ok(edge * 0.52 >= tile.imageWidth && edge * 0.4 >= tile.imageHeight)
        assert.ok(edge < Math.max(tile.imageWidth / 0.52, tile.imageHeight / 0.4) + 64)
      }
    }
  }
  assert.equal(displayDemand(1280, 640, 0), 0)
})

test('4K workspaces grow on demand without exceeding the source or the memory ceiling', () => {
  const memory = { ramGiB: 16, availableGiB: 8 }
  assert.equal(workingEdge(2048, 3840, 8192, 6144, false, memory), 3840)
  assert.equal(workingEdge(2048, 3840, 2990, 2000, false, memory), 2990)
  assert.equal(workingEdge(2048, 3840, 8192, 6144, true, memory), 2048)
  assert.equal(workingEdge(2048, 3840, 8192, 6144, false, { ...memory, availableGiB: 1.4 }), 2048)
  const edge = workingEdge(3072, 16384, 8192, 8192, false, memory)
  assert.ok(edge ** 2 <= 16_000_000)
})

test('RAW fit ignores unused panel space and still covers the cropped, rotated physical image', () => {
  const photo = { width: 6000, height: 4000, edit: blank() }
  const memory = { ramGiB: 32, availableGiB: 16 }
  const edge = (demand: number) => workingEdge(3072, demand, 6000, 4000, false, memory)
  assert.equal(edge(rawFitDemand(photo, 3300, 1800, 1)), 3072)
  assert.equal(edge(rawFitDemand(photo, 1920, 1280, 2)), 3840)
  assert.equal(rawFitDemand(photo, 0, 0, 1), 0)
  for (const rotation of [0, 1, 2, 3]) {
    for (const crop of [null, { x: 0.2, y: 0.1, w: 0.6, h: 0.7 }]) {
      photo.edit = { ...photo.edit, rotation, crop }
      const w = (rotation % 2 ? 4000 : 6000) * (crop?.w ?? 1)
      const h = (rotation % 2 ? 6000 : 4000) * (crop?.h ?? 1)
      const required = Math.min(2560 / w, 1500 / h) * 1.25 * 6000
      const demand = rawFitDemand(photo, 2560, 1500, 1.25)
      assert.ok(demand >= required && demand < required + 64)
    }
  }
})
