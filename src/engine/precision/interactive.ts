import type { Edit } from '../../core/model.ts'
import { developDefaults } from '../develop/settings.ts'
import { sameEdit } from '../../core/equality.ts'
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
  // Here the protected RAW has already been decoded and is tagged as such.
  // The reduced edit below is solely for classification, never for rendering.
  function recoveredOnly(edit: Edit) {
    return !stable.transfer && stable.scale === 1 && stable.protect === true &&
      edit.develop?.recover === true && sameEdit(edit.develop, { ...developDefaults, recover: true }) &&
      pointwise({ edit: { ...edit, develop: undefined } })
  }
  function select(edit: Edit, hardware: boolean, display = 0, ready = false) {
    // A second reduction before displacement changes the sampling grid,
    // even when the smaller image still fills every screen pixel.
    if (hasShape(edit)) {
      fast = undefined
      return stable
    }
    const target = Math.max(draftEdge, display)
    if (Math.max(stable.width, stable.height) <= target) return stable
    if (fast && Math.max(fast.width, fast.height) >= target) return fast
    if (edge > 2048 && hardware && accelerated && slow < 2 &&
        (pointwise({ edit }) || (ready && recoveredOnly(edit)))) return stable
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
  function canPresent(input: LinearSurface, edit: Edit) {
    return input === stable && accelerated && edge > 2048 && !stable.transfer &&
      (pointwise({ edit }) || recoveredOnly(edit))
  }
  return { select, record, finish, reset, canPresent }
}
