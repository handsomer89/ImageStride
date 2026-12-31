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
  // Here the protected RAW has already been decoded and is tagged as such.
  // The reduced edit below is solely for classification, never for rendering.
  function recoveredOnly(edit: Edit) {
    return !stable.transfer && stable.scale === 1 && stable.protect === true &&
      edit.develop?.recover === true && sameEdit(edit.develop, { ...developDefaults, recover: true }) &&
      pointwise({ edit: { ...edit, develop: undefined } })
  }
  function select(edit: Edit, hardware: boolean, display = 0) {
    // A second reduction before displacement changes the sampling grid,
    // even when the smaller image still fills every screen pixel.
    if (hasShape(edit)) {
      fast = undefined
      return stable
    }
    const target = Math.max(draftEdge, display)
    if (Math.max(stable.width, stable.height) <= target) return stable
    // The optional presentation surface and frame time do not determine
    // whether a supported grade can reuse the verified GPU input.
    if (hardware && accelerated && (pointwise({ edit }) || recoveredOnly(edit))) return stable
    if (fast && Math.max(fast.width, fast.height) >= target) return fast
    return fast = makeProxy(stable, target)
  }

  // A temporary CPU-only input tells us nothing about GPU availability.
  function record(input: LinearSurface, webgpu: boolean) {
    if (input === stable) accelerated = webgpu
  }
  function finish() {
    fast = undefined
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
