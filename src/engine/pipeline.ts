import type { Edit, Spot } from '../core/model'
import { processImage } from './imaging'
import { valuesFor } from './portrait/settings'
import { applyComplexion } from './portrait/complexion'
import { retouchSkin } from './portrait/repair'
import { sculpt } from './portrait/shape'
import { liquify } from './liquify'
import { mixColors } from './mixer'
import { gpuProcess } from './gpu'
import { applyCurves } from './curves'
import { applyLut } from './lut'
import { applySemantic, type Overlay } from './masks/semantic'
import { applyBackdrop } from './masks/backdrop'
import { applyLocal, localDefaults } from './localAdjust'
// Repair each spot by interpolating opposing edge samples. A soft feather
// gives a continuous boundary. Spots are replayed in their original order.
function heal(data: ImageData, spot: Spot) {
  const { width: w, height: h, data: d } = data
  const cx = Math.round(spot.x * w),
    cy = Math.round(spot.y * h),
    r = Math.max(2, Math.round(spot.r * w))
  const index = (x: number, y: number) =>
    4 * (Math.min(h - 1, Math.max(0, y)) * w + Math.min(w - 1, Math.max(0, x)))
  for (let y = Math.max(0, cy - r); y <= Math.min(h - 1, cy + r); y++) {
    for (let x = Math.max(0, cx - r); x <= Math.min(w - 1, cx + r); x++) {
      const dx = x - cx,
        dy = y - cy,
        dist = (dx * dx + dy * dy) / (r * r)
      if (dist >= 1) continue
      const ax = Math.ceil(Math.sqrt(r * r - dy * dy)),
        ay = Math.ceil(Math.sqrt(r * r - dx * dx))
      const X = 0.5 + dx / (2 * ax),
        Y = 0.5 + dy / (2 * ay),
        alpha = Math.min(1, (1 - dist) * 2)
      const l = index(cx - ax, y),
        right = index(cx + ax, y),
        t = index(x, cy - ay),
        b = index(x, cy + ay)
      const p = index(x, y)
      for (let k = 0; k < 3; k++) {
        const fill = ((1 - X) * d[l + k] + X * d[right + k] + (1 - Y) * d[t + k] + Y * d[b + k]) * 0.5
        d[p + k] += alpha * (fill - d[p + k])
      }
    }
  }
}
let hardware = true
export function setHardware(enabled: boolean) {
  hardware = enabled
}
export function renderPixels(raw: ImageData, edit: Edit, overlay: Overlay = false) {
  const p = edit.portrait
  const faces = p?.landmarks.faces.map((points, face) => ({ points, params: valuesFor(p, { face }) }))
  const repaired = faces ? retouchSkin(raw, faces, edit.repair) : raw
  const source = edit.complexion ? applyComplexion(repaired, edit.complexion) : repaired
  // Keep tiny thumbnails on CPU to avoid readback overhead.
  let result = hardware && raw.width * raw.height >= 100000 ? gpuProcess(source, edit) : null
  if (!result) {
    result = processImage(source, edit.values, edit.individuals)
    if (edit.mixer) result = mixColors(result, edit.mixer)
  }
  if (edit.curves) result = applyCurves(result, edit.curves)
  if (edit.lut) result = applyLut(result, edit.lut)
  if (edit.local || overlay === true)
    result = applyLocal(result, edit.local ?? localDefaults, overlay === true)
  const focus = typeof overlay === 'object' ? overlay.layer : undefined
  if (edit.semantic) result = applySemantic(result, edit.semantic, typeof focus === 'number' ? focus : -1)
  if (edit.background) result = applyBackdrop(result, edit.background, focus === 'background')
  if (p && faces) {
    const bodies = p.landmarks.bodies.map((points, body) => ({ points, params: valuesFor(p, { body }) }))
    result = sculpt(result, faces, bodies)
  }
  const warped = liquify(result, edit.warps)
  if (!edit.spots.length) return warped
  const target =
    warped === raw ? new ImageData(new Uint8ClampedArray(raw.data), raw.width, raw.height) : warped
  for (const spot of edit.spots) heal(target, spot)
  return target
}
export function hardwareEnabled() {
  return hardware
}
