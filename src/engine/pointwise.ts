import { blank, type Photo } from '../core/model.ts'
import { sameEdit } from '../core/equality.ts'

const empty = blank()
const channels = new Set([
  'exposure', 'temp', 'tint', 'contrast', 'highlights', 'shadows', 'whites', 'blacks', 'vibrance', 'saturation',
])

// Only independent per-pixel operations can change the working dimensions.
// Explicitly reject any new effect, geometry, RAW development or spatial pass.
export function pointwise(photo: Pick<Photo, 'edit' | 'sample'>) {
  const { values, ...rest } = photo.edit
  return photo.sample === undefined &&
    Object.entries(values).every(([key, v]) =>
      Object.hasOwn(empty.values, key) && (v === 0 || (channels.has(key) && Number.isFinite(v))),
    ) &&
    sameEdit({ ...rest, values: empty.values, manual: [], softExposure: true }, empty)
}
