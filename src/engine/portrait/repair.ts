import { copyPortrait, type FloatCrop, type PortraitImage } from './pixels.ts'
import { pack, unpack, sampleMap, transformMap, type Raster } from '../masks/raster.ts'
import type { Point, Skin } from './types.ts'
import { classicSkin, enhanceSkin, finishSkinColour, skinArea } from './skin.ts'

export type RepairMode = 'classic' | 'neural' | 'hybrid'
export type RepairPatch = {
  face: number
  x: number
  y: number
  w: number
  h: number
  map: Raster
  count: number
}
export type RepairSettings = { mode: RepairMode; protect: boolean }
export type RepairEdit = RepairSettings & {
  patches: RepairPatch[]
  people?: Record<number, RepairSettings>
  manual?: boolean
}
export function repairFor(edit: RepairEdit | undefined, face: number | null): RepairSettings {
  const state = (face !== null && edit?.people?.[face]) || edit
  return { mode: state?.mode ?? 'classic', protect: state?.protect ?? true }
}
export function setRepair(
  edit: RepairEdit | undefined,
  face: number | null,
  value: RepairSettings,
  manual = true,
): RepairEdit {
  const before = edit ?? { mode: 'classic', protect: true, patches: [] }
  if (face === null) return { ...before, mode: value.mode, protect: value.protect, manual }
  return { ...before, people: { ...before.people, [face]: { mode: value.mode, protect: value.protect } } }
}
export function clearRepair(edit: RepairEdit | undefined, face: number | null): RepairEdit | undefined {
  if (!edit) return
  const people = { ...edit.people }
  if (face === null) {
    if (!Object.keys(people).length) return
    return { ...edit, mode: 'classic', protect: true, manual: false }
  }
  delete people[face]
  if (!Object.keys(people).length && edit.mode === 'classic' && !edit.manual) return
  return { ...edit, people }
}
type Subject = { points: Point[]; params: Skin }

export function transformRepair(value: RepairEdit, rotate: boolean): RepairEdit {
  return {
    ...value,
    patches: value.patches.map((p) => ({
      ...p,
      ...(rotate ? { x: 1 - p.y - p.h, y: p.x, w: p.h, h: p.w } : { x: 1 - p.x - p.w }),
      map: transformMap(p.map, rotate),
    })),
  }
}
const clamp = (t: number) => Math.max(0, Math.min(1, t))
const channel = (n: number) => Math.max(1, Math.min(255, 128 + n))

// Encode premultiplied RGB corrections. The original, unchanged high-frequency
// detail survives upsampling. Store red-vs-dark mix separately for two sliders.
export function encodeRepair(input: ImageData, points: Point[], rgba: Uint8ClampedArray, mask: Uint8Array) {
  const { width: w, height: h, data: src } = input
  const area = skinArea(input, points)
  const n = w * h
  if (rgba.length !== src.length || mask.length !== n) throw Error('修补区域尺寸不一致')
  const data = new Uint8Array(n * 6)
  data.fill(128, 0, n * 3)
  const radius = Math.max(2, Math.round(Math.min(w, h) * 0.009))
  let count = 0
  for (let i = 0; i < n; i++) {
    if (!area[i] || !mask[i] || !src[4 * i + 3]) continue
    const r = rgba[4 * i] - src[4 * i],
      g = rgba[4 * i + 1] - src[4 * i + 1],
      b = rgba[4 * i + 2] - src[4 * i + 2]
    if (!(r || g || b)) continue
    const lift = (r * 3 + g * 6 + b) * 0.1
    const red = (g - r) * 0.85 + (b - r) * 0.15
    data[i] = channel(r)
    data[i + n] = channel(g)
    data[i + n * 2] = channel(b)
    data[i + n * 3] = mask[i]
    data[i + n * 4] = Math.round(255 * clamp((red + 2) / 12))
    count++
    // Keep very dark, compact marks opt-out. A soft halo avoids a visible ring.
    if (lift > 60 && red < 8) {
      const x = i % w,
        y = Math.floor(i / w)
      for (let py = Math.max(0, y - radius); py <= Math.min(h - 1, y + radius); py++) {
        for (let px = Math.max(0, x - radius); px <= Math.min(w - 1, x + radius); px++) {
          const j = 5 * n + py * w + px
          const d = ((px - x) ** 2 + (py - y) ** 2) / (radius * radius)
          if (d < 1) data[j] = Math.max(data[j], Math.round(255 * clamp((1 - d) * 2.5)))
        }
      }
    }
  }
  return { map: pack(w, h, 6, data), count }
}

export function retouchSkin(raw: ImageData, faces: Subject[], repair?: RepairEdit): ImageData
export function retouchSkin(raw: FloatCrop, faces: Subject[], repair?: RepairEdit): FloatCrop
export function retouchSkin(raw: PortraitImage, faces: Subject[], repair?: RepairEdit): PortraitImage {
  if (!repair || !repair.patches.length) return enhanceSkin(raw, faces)
  const { width, height, data } = raw
  const modes = faces.map((_, i) => repairFor(repair, i))
  const available = new Set(repair.patches.map((p) => p.face))
  // Avoid a full-frame intermediate if no other skin controls are active.
  let output = classicSkin(
    raw,
    faces.map((f, i) =>
      modes[i].mode === 'neural' && available.has(i)
        ? { ...f, params: { ...f.params, acne: 0, spots: 0 } }
        : f,
    ),
  )
  for (const patch of repair.patches) {
    const params = faces[patch.face]?.params
    const setting = modes[patch.face]
    if (!setting || setting.mode === 'classic') continue
    const neural = setting.mode === 'neural'
    if (!params || !(params.acne || params.spots) || !patch.count) continue
    if (output === raw) {
      output = copyPortrait(raw)
    }
    const dst = output.data
    const left = Math.max(0, Math.round(patch.x * width)),
      top = Math.max(0, Math.round(patch.y * height))
    const dw = Math.min(width - left, Math.round(patch.w * width)),
      dh = Math.min(height - top, Math.round(patch.h * height))
    const { w, h } = patch.map,
      n = w * h
    const sample = sampleMap(unpack(patch.map), w, h, dw, dh)
    const keep = (params.textureKeep ?? 0) / 100
    for (let y = 0; y < dh; y++) {
      let i = ((top + y) * width + left) * 4
      for (let x = 0; x < dw; x++, i += 4) {
        if (!data[i + 3]) continue
        const confidence = sample(x, y, 3 * n) / 255
        const guard = setting.protect ? sample(x, y, 5 * n) / 255 : 0
        if (!confidence && !guard) continue
        const redness = sample(x, y, 4 * n) / 255
        const amount = (params.spots + (params.acne - params.spots) * redness) / 100
        let high = 0
        if (keep && confidence && x > 0 && x + 1 < dw && y > 0 && y + 1 < dh) {
          const j = i + 1,
            stride = width * 4
          high =
            keep *
            Math.max(
              -4,
              Math.min(4, data[j] - 0.25 * (data[j - 4] + data[j + 4] + data[j - stride] + data[j + stride])),
            ) *
            confidence
        }
        // The learned output already contains the network's soft blending.
        // Hybrid retains classic correction in low-confidence regions.
        const blend = neural ? 1 : clamp(confidence * 1.2) * 0.82
        for (let c = 0; c < 3; c++) {
          const delta = (sample(x, y, n * c) - 128 + high) * amount
          const other = dst[i + c] - data[i + c]
          dst[i + c] = data[i + c] + (1 - guard) * (neural ? other + delta : other + (delta - other) * blend)
        }
      }
    }
  }
  return finishSkinColour(raw, faces, output)
}
