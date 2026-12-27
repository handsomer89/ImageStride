import type { LensEdit } from '../../engine/depth/lens'
import { hasGarmentArea } from '../../engine/garment/selection.ts'
import { hasGarment, type GarmentEdit } from '../../engine/garment/settings.ts'
import { unpack, type Raster } from '../../engine/masks/raster.ts'
import {
  effectiveTargets,
  hasLocalRetouch,
  hasRegion,
  hasTone,
  type SemanticEdit,
} from '../../engine/masks/semantic.ts'
import type { Landmarks } from '../../engine/portrait/types'

// Edits, undo steps and brush strokes replace raster objects. Keep only a small
// summary per immutable mask so slider drags never rebuild pixel buffers.
type Range = { min: number; max: number }
const ranges = new WeakMap<Raster, Range | null>()
function range(map?: Raster, planes = 1) {
  if (!map || map.planes !== planes) return
  if (ranges.has(map)) return ranges.get(map)
  try {
    const bytes = unpack(map)
    let min = 255,
      max = 0
    for (let i = 0; i < bytes.length; i++) {
      const b = bytes[i]
      if (b < min) min = b
      if (b > max) max = b
      if (!min && max === 255) break
    }
    const bounds = { min, max }
    ranges.set(map, bounds)
    return bounds
  } catch {
    ranges.set(map, null)
  }
}

export function hasMatte(map?: Raster, inverse = false) {
  const bounds = range(map)
  return !!bounds && (inverse ? bounds.min < 255 : bounds.max > 0)
}

export function hasBlend(map: Raster) {
  const bounds = range(map, 3)
  return !!bounds && (bounds.min !== 128 || bounds.max !== 128)
}

export function hasLens(lens?: LensEdit) {
  if (!lens?.enabled || !(lens.strength > 0)) return false
  const depth = range(lens.depth)
  const protect = lens.protect && lens.matte
  const matte = protect && range(protect)
  if (!depth || (protect && !matte)) return false
  if (lens.paint) {
    const brush = range(lens.paint)
    if (!brush?.max) return false
    // A blur brush can override both subject protection and the focus plane.
    if (brush.max > 128) return true
  }
  if (matte && matte.min === 255) return false
  const plane = lens.plane / 100,
    tolerance = Math.max(0.005, lens.range / 200)
  return (
    (lens.foreground > 0 && depth.max / 255 > plane + tolerance) ||
    (lens.background > 0 && depth.min / 255 < plane - tolerance)
  )
}

type Coverage = { source: Raster; classes: number; solid: number; painted: number; erased: number }
const coverage = new WeakMap<Raster, Coverage>()
function regionCoverage(map: Raster, custom?: Raster) {
  const key = custom ?? map
  const saved = coverage.get(key)
  if (saved?.source === map) return saved
  try {
    const raw = unpack(map),
      mask = custom && unpack(custom),
      n = map.w * map.h
    let classes = 0,
      solid = 0,
      painted = 0,
      erased = 0
    // Two weighted classes per pixel. A zero-weight label has no coverage.
    // The hair/body retouch pass ignores regions without a sample >= 88.
    for (let i = 0; i < n; i++) {
      if (raw[i] >= 36) return
      const a = 1 << Math.floor(raw[i] / 6),
        b = 1 << raw[i] % 6,
        weight = raw[n + i]
      const strong = (weight >= 88 ? a : 0) | (weight <= 167 ? b : 0)
      classes |= (weight ? a : 0) | (weight < 255 ? b : 0)
      solid |= strong
      if (mask && mask[i] >= 88) painted |= strong
      if (mask && mask[i] <= 167) erased |= strong
    }
    const result = { source: map, classes, solid, painted, erased }
    coverage.set(key, result)
    return result
  } catch {
    return
  }
}

export function hasSelection(edit?: SemanticEdit) {
  return edit?.layers.some((layer) => {
    if (!hasRegion(layer)) return false
    const { custom, invert } = layer,
      { map } = edit
    if (map?.planes !== 2 || (custom && (custom.planes !== 1 || custom.w !== map.w || custom.h !== map.h)))
      return false
    // A painted tone mask replaces the detected weights. Avoid scanning the
    // class map again for each new brush stroke.
    if (custom && hasTone(layer)) return hasMatte(custom, invert)
    const found = regionCoverage(map, custom)
    if (!found) return false
    const target = effectiveTargets(layer)
    if (hasTone(layer) && found.classes & target) return true
    const selected = custom ? (invert ? found.erased : found.painted) : found.solid
    // A single-target brush can extend a missed edge of hair or skin into
    // the background. Combined masks stay locked to the detected class.
    return ([2, 4] as const).some(
      (bit) => hasLocalRetouch(layer, bit) && !!(selected & (custom && target === bit ? bit | 1 : bit)),
    )
  })
}

type Clothing = { source: Raster; manual?: boolean; faces?: Landmarks['faces']; active: boolean }
const clothing = new WeakMap<Raster, Clothing>()
export function hasClothing(edit?: GarmentEdit, landmarks?: Landmarks) {
  if (!edit?.map || !hasGarment(edit)) return false
  const key = edit.custom ?? edit.map
  const saved = clothing.get(key)
  if (saved?.source === edit.map && saved.manual === edit.manual && saved.faces === landmarks?.faces)
    return saved.active
  let active = false
  try {
    active = hasGarmentArea(edit, landmarks)
  } catch {
    // An incompatible saved selection must not prevent opening the editor.
  }
  clothing.set(key, { source: edit.map, manual: edit.manual, faces: landmarks?.faces, active })
  return active
}
