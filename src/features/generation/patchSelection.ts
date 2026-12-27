import type { PatchMask } from '../../engine/generation/patch.ts'

export type PatchSelection = {
  state: 'same' | 'trimmed' | 'empty' | 'expanded'
  mask?: PatchMask
}

// A fill was sampled in a fixed rectangle. Editing its coverage must never
// stretch that sample, expose its context, or change the stored candidate.
export function limitPatchSelection(original?: PatchMask, edited?: PatchMask): PatchSelection {
  if (!original || !edited) return { state: 'empty' }
  if (
    original.width !== edited.width ||
    original.height !== edited.height ||
    original.alpha.length !== edited.alpha.length ||
    edited.alpha.length !== edited.width * edited.height
  )
    return { state: 'expanded' }
  let clipped: Uint8Array | undefined
  let trimmed = false
  let visible = false
  let requested = false
  for (let i = 0; i < edited.alpha.length; i++) {
    const limit = original.alpha[i]
    const value = edited.alpha[i]
    if (value > limit) {
      // Ordinary erasing and undo need no additional raster.
      clipped ??= edited.alpha.slice()
      clipped[i] = limit
    } else if (value < limit) trimmed = true
    if (value > 32) {
      requested = true
      if (limit > 32) visible = true
    }
  }
  // Never pass an empty mask to stampLayout, even when the user has selected
  // another object entirely outside the candidate's original coverage.
  if (!requested) return { state: 'empty' }
  if (clipped) return { state: 'expanded', mask: visible ? { ...edited, alpha: clipped } : undefined }
  return trimmed ? { state: 'trimmed', mask: edited } : { state: 'same', mask: original }
}
