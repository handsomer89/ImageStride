import { blank, type Photo } from '../core/model.ts'
import { sameEdit } from '../core/equality.ts'
import { hasPortrait } from './portrait/settings.ts'

const empty = blank()
const channels = new Set([
  'exposure', 'temp', 'tint', 'contrast', 'highlights', 'shadows', 'whites', 'blacks', 'vibrance', 'saturation',
])

// Only independent per-pixel operations can change the working dimensions.
// Explicitly reject any new effect, geometry, RAW development or spatial pass.
export function pointwise(photo: Pick<Photo, 'edit' | 'sample'>) {
  // Landmarks, mask protection and repair choices do not change pixels
  // without a portrait operation or a warp. Keep neutral slider resets cheap.
  const { values, portrait, ...rest } = photo.edit
  if (portrait && hasPortrait(portrait)) return false
  return photo.sample === undefined &&
    Object.entries(values).every(([key, v]) =>
      Object.hasOwn(empty.values, key) && (v === 0 || (channels.has(key) && Number.isFinite(v))),
    ) &&
    sameEdit({ ...rest, face: null, guard: undefined, guardPaused: undefined, repair: undefined,
      values: empty.values, manual: [], softExposure: true }, empty)
}
