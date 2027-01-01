import type { Crop, Edit, Photo } from '../core/model.ts'
import { pointwise } from './pointwise.ts'
import { hasLocalRetouch } from './masks/semantic.ts'
import { outputGeometry } from './precision/geometry.ts'
import { developMargin } from './precision/noise.ts'
import { validDevelop } from './develop/settings.ts'

// A window can carry absolute coordinates and a finite filter footprint.
// Keep pointwise() strict for callers that actually change the input grid.
export function windowGrade({ edit, sample }: Pick<Photo, 'edit' | 'sample'>) {
  const { develop, semantic, values } = edit
  if (develop && (develop.neural || !validDevelop(develop))) return false
  if (semantic?.layers.some(l => hasLocalRetouch(l, 2) || hasLocalRetouch(l, 4))) return false
  return pointwise({ sample, edit: {
    ...edit, rotation: 0, mirror: false, crop: null, develop: undefined,
    mixer: undefined, manualMixer: undefined, curves: undefined, manualCurves: undefined,
    finish: undefined, lut: undefined, syncedEffects: undefined, local: undefined, semantic: undefined,
    values: { ...values, sharpness: 0, vignette: 0 },
  } })
}

export type Domain = { x: number; y: number; width: number; height: number }

// 'area' is on the cropped export grid. Read outside the crop as well:
// development precedes orientation, grading and the final crop. Margins
// of consecutive filters add. Never use a pan buffer as a filter boundary.
export function nativeWindow(photo: { width: number; height: number; edit: Edit }, area: Crop) {
  const { edit, width, height } = photo
  const { fullWidth, fullHeight, left, top, stepX, stepY } = outputGeometry(photo, edit, 0)
  const pad = (edit.develop ? developMargin(edit.develop) : 0) + (edit.values.sharpness ? 1 : 0)
  const x = Math.max(0, Math.floor(left + area.x * stepX) - pad)
  const y = Math.max(0, Math.floor(top + area.y * stepY) - pad)
  const w = Math.min(fullWidth, Math.ceil(left + (area.x + area.w) * stepX) + pad) - x
  const h = Math.min(fullHeight, Math.ceil(top + (area.y + area.h) * stepY) + pad) - y
  const domain = { x, y, width: fullWidth, height: fullHeight }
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
