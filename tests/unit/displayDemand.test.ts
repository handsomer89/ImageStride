import assert from 'node:assert/strict'
import test from 'node:test'
import { displayDemand, workingEdge } from '../../src/engine/displayDemand.ts'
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
