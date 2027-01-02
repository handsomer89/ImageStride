import type { Edit } from '../../core/model.ts'
import { valuesFor } from './settings.ts'
import { bodyKeys, shapeKeys, skinKeys, type PortraitEdit } from './types.ts'

const geometry = new Set<string>([...shapeKeys, ...bodyKeys])

// One RGBA8 plate, a drawing buffer and bounded mesh/edge streams.
// The transferable output takes the place of the normal draft bitmap.
export function portraitBytes({ width, height }: Pick<ImageData, 'width' | 'height'>) {
  return width * height * 8 + 1024 ** 2
}

// A zero still identifies a shape gesture. It has no displacement after
// release and must not disable subsequent native colour and skin edits.
export function hasShape(edit: Edit, includeReset = false) {
  const p = edit.portrait
  if (edit.warps.length) return true
  if (!p) return false
  return (includeReset && p.manual.some(k => geometry.has(k))) ||
    [p.values, ...Object.values(p.people), ...Object.values(p.bodies)]
      .some(patch => Object.entries(patch).some(([key, value]) => geometry.has(key) && (includeReset || value)))
}

// Geometry does not affect retouch. Keep the group and effective per-face
// settings, including legacy side links and explicit single-person zeros.
export function skinParams(p?: PortraitEdit) {
  if (!p) return
  return [p.landmarks, skinKeys.map(k => p.values[k]), ...p.landmarks.faces.map((_, face) => {
    const values = valuesFor(p, { face })
    return skinKeys.map(k => values[k])
  })]
}

// Start from all fields so a new upstream effect invalidates by default.
// Warp, protection and finishing are always evaluated on the current edit.
export function warpBaseKey(edit: Edit) {
  return {
    ...edit, portrait: skinParams(edit.portrait), warps: undefined, guard: undefined,
    spots: undefined, healing: undefined, finish: undefined, layers: undefined,
  }
}
