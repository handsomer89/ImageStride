import type { Edit } from '../core/model'
import { processImage } from './imaging'
import { valuesFor } from './portrait/settings'
import { applyComplexion } from './portrait/complexion'
import { retouchSkin } from './portrait/repair'
import { reshape, showGuard } from './guard'
import { applyLighting, hasLighting } from './lighting'
import { blurLens, showFocus } from './depth/bokeh'
import { developCpu } from './develop/noise'
import { profilePixels } from './develop/profile'
import { developDefaults, type DevelopSettings } from './develop/settings'
import { mixColors } from './mixer'
import { gpuProcess, gpuDevelop, gpuFinish } from './gpu'
import { applyFinish, hasFinish } from './finishing'
import { applyHealing } from './healing'
import { applyCurves } from './curves'
import { isLumaIdentity } from './luma'
import { applyLut } from './lut'
import { applySemantic, type Overlay } from './masks/semantic'
import { applyGarment } from './garment'
import { applyBackdrop } from './masks/backdrop'
import { applyLocal, localDefaults } from './localAdjust'
import { replaySpot } from './healing/spot'
let hardware = true
export function setHardware(enabled: boolean) {
  hardware = enabled
}
export function detailPixels(raw: ImageData, v: DevelopSettings, edges = false) {
  const result =
    (hardware && raw.width * raw.height >= 16000 ? gpuDevelop(raw, v, edges) : null) ??
    developCpu(raw, v, edges)
  return edges ? result : profilePixels(result, v.profile, result !== raw)
}
function clipping(input: ImageData, mode: 'clipping' | 'shadows' | 'highlights') {
  const { data, width, height } = input
  const out = new ImageData(width, height)
  out.data.set(data)
  for (let i = 0; i < data.length; i += 4) {
    if (!data[i + 3]) continue
    if (mode !== 'shadows' && Math.max(data[i], data[i + 1], data[i + 2]) >= 255) {
      out.data[i] = 255
      out.data[i + 1] = 36
      out.data[i + 2] = 20
    } else if (mode !== 'highlights' && Math.max(data[i], data[i + 1], data[i + 2]) <= 2) {
      out.data[i] = 30
      out.data[i + 1] = 90
      out.data[i + 2] = 255
    }
  }
  return out
}
function faceParams(p: Edit['portrait']) {
  return p?.landmarks.faces.map((points, face) => ({ points, params: valuesFor(p, { face }) }))
}
export function renderPixels(
  raw: ImageData, edit: Edit, overlay: Overlay = false, keepBase?: (base: ImageData) => void,
  domain?: import('./nativeWindow').Domain,
) {
  const focus = typeof overlay === 'object' ? overlay.layer : undefined
  if (focus === 'edges') return detailPixels(raw, edit.develop ?? developDefaults, true)
  const developed = edit.develop ? detailPixels(raw, edit.develop) : raw
  const p = edit.portrait
  const faces = faceParams(p)
  const repaired = faces ? retouchSkin(developed, faces, edit.repair) : developed
  const source = edit.complexion ? applyComplexion(repaired, edit.complexion) : repaired
  // Keep tiny thumbnails on CPU to avoid readback overhead.
  let result = hardware && raw.width * raw.height >= 100000 ? gpuProcess(source, edit, domain) : null
  // In WebGL the active Luma graph includes both its master and its RGB
  // channels in the existing adjustment pass. Never apply these twice.
  const graphRendered = result && !isLumaIdentity(edit.curves?.luma)
  if (!result) {
    result = processImage(source, edit.values, edit.individuals, edit.softExposure, domain)
    if (edit.mixer) result = mixColors(result, edit.mixer)
  }
  if (edit.curves && !graphRendered) result = applyCurves(result, edit.curves)
  if (edit.lut) result = applyLut(result, edit.lut)
  if (edit.local || overlay === true)
    result = applyLocal(result, edit.local ?? localDefaults, overlay === true, domain)
  if (edit.semantic) result = applySemantic(result, edit.semantic, typeof focus === 'number' ? focus : -1, domain)
  if (edit.garment) result = applyGarment(result, edit.garment, focus === 'garment', p?.landmarks)
  if (edit.background) result = applyBackdrop(result, edit.background, focus === 'background')
  if ((focus === 'guard' || focus === 'freeze') && edit.guard)
    return showGuard(result, edit.guard, focus === 'freeze')
  if (edit.lighting) result = applyLighting(result, edit.lighting, p?.landmarks)
  if (edit.lens) {
    if (focus === 'focus' || focus === 'depth') return showFocus(result, edit.lens, focus === 'depth')
    result = blurLens(result, edit.lens)
  }
  keepBase?.(result)
  return renderShape(result, edit, overlay, faces, keepBase ? result : raw, !!keepBase)
}

// All displacements, including overlapping faces, read the same unwarped
// pixels. If the last stroke is reset, a spot must not modify that source.
export function renderShape(
  result: ImageData, edit: Edit, overlay: Overlay = false,
  faces = faceParams(edit.portrait), readonlySource = result, reuse = true,
) {
  const focus = typeof overlay === 'object' ? overlay.layer : undefined
  const p = edit.portrait
  const bodies = p?.landmarks.bodies.map((points, body) => ({ points, params: valuesFor(p, { body }) })) ?? []
  const plate =
    (hasLighting(edit.lighting) || edit.lens?.enabled) && edit.background?.mode !== 'transparent'
      ? undefined
      : edit.background
  const warped = reshape(result, faces ?? [], bodies, edit.warps, edit.guard, plate, reuse)
  const finish = (pixels: ImageData) => {
    const warning = focus === 'clipping' || focus === 'shadows' || focus === 'highlights'
    if (overlay && !warning) return pixels
    let adjusted = edit.healing?.length ? applyHealing(pixels, edit.healing) : pixels
    if (edit.finish && hasFinish(edit.finish))
      adjusted =
        (hardware && adjusted.width * adjusted.height >= 16000 ? gpuFinish(adjusted, edit.finish) : null) ??
        applyFinish(adjusted, edit.finish)
    return warning ? clipping(adjusted, focus) : adjusted
  }
  if (!edit.spots.length) return finish(warped)
  const target =
    warped === readonlySource ? new ImageData(new Uint8ClampedArray(warped.data), warped.width, warped.height) : warped
  for (const spot of edit.spots) replaySpot(target, spot)
  return finish(target)
}
export function hardwareEnabled() {
  return hardware
}
