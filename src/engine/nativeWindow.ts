import type { Crop, Edit, Photo } from '../core/model.ts'
import { portraitRadius } from './imaging.ts'
import { hasShape } from './portrait/warpBase.ts'
import { skinWindow } from './precision/retouch.ts'
import { pointwise } from './pointwise.ts'
import { hasLocalRetouch } from './masks/semantic.ts'
import { outputGeometry } from './precision/geometry.ts'
import { developMargin } from './precision/noise.ts'
import { validDevelop } from './develop/settings.ts'

// A window can carry absolute coordinates and a finite filter footprint.
// Keep pointwise() strict for callers that actually change the input grid.
export function windowGrade({ edit, sample }: Pick<Photo, 'edit' | 'sample'>) {
  const { develop, semantic, values } = edit
  if (hasShape(edit)) return false
  if (develop && (develop.neural || !validDevelop(develop))) return false
  if (semantic?.layers.some(l => hasLocalRetouch(l, 2) || hasLocalRetouch(l, 4))) return false
  return pointwise({ sample, edit: {
    ...edit, rotation: 0, mirror: false, crop: null, develop: undefined,
    portrait: undefined, individuals: [],
    mixer: undefined, manualMixer: undefined, curves: undefined, manualCurves: undefined,
    finish: undefined, lut: undefined, syncedEffects: undefined, local: undefined, semantic: undefined,
    values: { ...values, sharpness: 0, vignette: 0, smooth: 0, even: 0, brighten: 0 },
  } })
}

type Size = { width: number; height: number }
export type Domain = Size & { x: number; y: number; output?: Size }
export type Region = Crop & { grid?: Size }

export function sameGrid(a: Region, b: Region) {
  return a.grid?.width === b.grid?.width && a.grid?.height === b.grid?.height
}

// 'area' is on the cropped display grid, capped at the export resolution. Read outside the crop as well:
// development precedes orientation, grading and the final crop. Margins
// of consecutive filters add. Never use a pan buffer as a filter boundary.
export function nativeWindow(photo: { width: number; height: number; edit: Edit }, area: Region) {
  const { edit, width, height } = photo
  const { fullWidth, fullHeight, left, top, stepX, stepY } = outputGeometry(photo, edit, 0, area.grid)
  const { sharpness, smooth, even } = edit.values
  const pad = (sharpness ? 1 : 0) + (smooth || even || edit.individuals.length ? portraitRadius(fullWidth, fullHeight) : 0)
  const bounds = skinWindow({ width: fullWidth, height: fullHeight }, edit, {
    left: Math.floor(left + area.x * stepX) - pad, top: Math.floor(top + area.y * stepY) - pad,
    right: Math.ceil(left + (area.x + area.w) * stepX) + pad,
    bottom: Math.ceil(top + (area.y + area.h) * stepY) + pad,
  })
  const margin = edit.develop ? developMargin(edit.develop) : 0
  const x = Math.max(0, bounds.left - margin), y = Math.max(0, bounds.top - margin)
  const w = Math.min(fullWidth, bounds.right + margin) - x
  const h = Math.min(fullHeight, bounds.bottom + margin) - y
  const domain: Domain = { x, y, width: fullWidth, height: fullHeight }
  if (area.grid) domain.output = { width: area.w, height: area.h }
  const u = edit.mirror ? fullWidth - x - w : x
  const input = [
    { x: u, y, w, h },
    { x: y, y: height - u - w, w: h, h: w },
    { x: width - u - w, y: height - y - h, w, h },
    { x: width - y - h, y: u, w: h, h: w },
  ][edit.rotation]
  const crop = {
    x: (left + area.x * stepX - x) / w, y: (top + area.y * stepY - y) / h,
    w: area.w * stepX / w, h: area.h * stepY / h,
  }
  return { input, domain, w, h, crop: !crop.x && !crop.y && crop.w === 1 && crop.h === 1 ? null : crop }
}
