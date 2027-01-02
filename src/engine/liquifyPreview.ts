import type { Edit } from '../core/model.ts'
import { hasPortrait } from './portrait/settings.ts'
import { hasFinish } from './finishing/settings.ts'

// No downstream operator can overwrite a private retained warp frame.
// Pure manual protection is spatially local when the source and matte are
// fixed. Combined portrait warps track displaced coverage and stay uncached.
export function manualLiquifyPreview(edit: Edit) {
  return edit.warps.length > 0 &&
    !(edit.portrait && hasPortrait(edit.portrait)) &&
    !edit.spots.length && !edit.healing?.length && !hasFinish(edit.finish)
}
