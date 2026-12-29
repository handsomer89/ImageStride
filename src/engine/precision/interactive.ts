import type { Edit } from '../../core/model.ts'
import { pointwise } from '../pointwise.ts'
import { hasShape } from '../portrait/warpBase.ts'
import { makeProxy } from './proxy.ts'
import type { LinearSurface } from './surface.ts'

// The worker's stable RGB16 source is sufficient for display and light GPU
// edits. Allocate one smaller input only when a gesture needs it.
export function interactivePreview(stable: LinearSurface, draftEdge: number, edge: number) {
  let fast: LinearSurface | undefined
  let accelerated = false
  let slow = 0
  function select(edit: Edit, hardware: boolean, display = 0) {
    // A second reduction before displacement changes the sampling grid,
    // even when the smaller image still fills every screen pixel.
    if (hasShape(edit)) {
      fast = undefined
      return stable
    }
    const target = Math.max(draftEdge, display)
    if (Math.max(stable.width, stable.height) <= target) return stable
    if (fast && Math.max(fast.width, fast.height) >= target) return fast
    if (edge > 2048 && hardware && accelerated && slow < 2 && pointwise({ edit })) return stable
    return fast = makeProxy(stable, target)
  }

  // Only a completed WebGPU pass qualifies. Two slow frames or a single
  // long stall switch the rest of this gesture to the smaller input.
  function record(draft: boolean, input: LinearSurface, webgpu: boolean, ms: number) {
    if (draft && input === fast) return
    accelerated = webgpu
    if (draft) slow = ms > 80 ? 2 : ms > 40 ? slow + 1 : 0
  }
  function finish() {
    fast = undefined
    slow = 0
  }
  function reset() {
    finish()
    accelerated = false
  }
  return { select, record, finish, reset }
}
