import { pack, sampleMap, unpack, type Raster } from '../masks/raster.ts'
import { regionWeights } from '../masks/semantic.ts'
import type { Landmarks } from '../portrait/types.ts'
import type { GarmentEdit } from './settings.ts'
import { fade, garmentWeights } from './selection.ts'

// A small bright handle or a flower stem can disappear between two downsampled
// pixel centres. Include the strongest sample within each destination cell,
// but do not grow the mask across adjacent garment cells.
function projectObject(mask: Raster, w: number, h: number) {
  if (mask.planes !== 1) throw Error('请选择单通道物件蒙版')
  const raw = unpack(mask)
  if (mask.w === w && mask.h === h) return raw
  const sample = sampleMap(raw, mask.w, mask.h, w, h)
  const out = new Uint8Array(w * h)
  for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i++) out[i] = Math.round(sample(x, y))
  if (mask.w > w || mask.h > h) {
    for (let y = 0, p = 0; y < mask.h; y++) {
      const row = Math.floor(((y + 0.5) * h) / mask.h) * w
      for (let x = 0; x < mask.w; x++, p++) {
        const k = row + Math.floor(((x + 0.5) * w) / mask.w)
        out[k] = Math.max(out[k], raw[p])
      }
    }
  }
  return out
}

// The custom plane stores the user's intent, not the final protected mask.
// Face and skin attenuation is applied only in garmentWeights, never baked
// into a brush stroke. Repeating a selection is therefore idempotent.
export function protectHeldObject(edit: GarmentEdit, object: Raster, landmarks?: Landmarks) {
  const before = garmentWeights(edit, landmarks)
  const { map, custom } = edit
  const pixels = custom ? unpack(custom).slice() : regionWeights(map, 16)
  const objectAlpha = projectObject(object, map.w, map.h)
  for (let i = 0; i < pixels.length; i++) {
    const keep = Math.round(255 * (1 - fade(objectAlpha[i], 54, 185)))
    pixels[i] = Math.min(pixels[i], keep)
  }
  const next = { ...edit, custom: pack(map.w, map.h, 1, pixels) }
  const remaining = garmentWeights(next, landmarks)
  const excluded = new Uint8Array(before.length)
  let total = 0,
    removed = 0,
    visible = false
  for (let i = 0; i < before.length; i++) {
    total += before[i]
    excluded[i] = before[i] - remaining[i]
    removed += excluded[i]
    if (remaining[i] >= 128) visible = true
  }
  const fraction = total ? removed / total : 0
  const issue =
    removed === 0
      ? '所选物件未覆盖衣物，无需保护。'
      : !visible
        ? '已选中整片衣物，请在要保留的衣料上减选。'
        : ''
  return { remaining, excluded, fraction, issue, edit: issue ? undefined : next }
}
export type ObjectProtection = ReturnType<typeof protectHeldObject>
