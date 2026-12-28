import type { Rgb16 } from '../precision/surface.ts'
import { code, level } from '../precision/retouchSurface.ts'
import { pack, sampleMap, unpack, transformMap } from '../masks/raster.ts'
import type { Point } from './types'
import { skinArea } from './skin.ts'
import type { RepairPatch } from './repair'

export type ComplexionSettings = { strength: number; texture: number }
export type ComplexionEdit = ComplexionSettings & {
  manual?: boolean
  patches: RepairPatch[]
  people?: Record<number, ComplexionSettings>
}
export const complexionDefaults: ComplexionSettings = { strength: 65, texture: 40 }

export function updateComplexion(edit: ComplexionEdit, settings: ComplexionSettings, who: number | null) {
  if (who === null) return { ...edit, ...settings, manual: true }
  const people = { ...edit.people }
  if (who >= 0) people[who] = settings
  return { ...edit, people }
}
export function clearComplexion(edit: ComplexionEdit, who: number | null) {
  const people = { ...edit.people }
  if (who === null) {
    if (!Object.keys(people).length) return
    return { ...edit, strength: 0, texture: complexionDefaults.texture, manual: false }
  }
  delete people[who]
  if (!Object.keys(people).length && !edit.strength && !edit.manual) return
  return { ...edit, people }
}

export function transformComplexion(edit: ComplexionEdit, rotate: boolean): ComplexionEdit {
  return {
    ...edit,
    patches: edit.patches.map((p) => ({
      ...p,
      ...(rotate ? { x: 1 - p.y - p.h, y: p.x, w: p.h, h: p.w } : { x: 1 - p.x - p.w }),
      map: transformMap(p.map, rotate),
    })),
  }
}

// A compact, signed blend map with a soft falloff inside the feature mask.
// No replacement photograph is stored, and luminosity remains image-dependent.
export function encodeBlend(input: ImageData, points: Point[], blend: Float32Array) {
  const { width: w, height: h } = input,
    n = w * h
  if (blend.length !== 3 * n) throw Error('匀肤图层数据无效')
  const area = skinArea(input, points)
  // Distance to the nearest excluded pixel. Fade within the face, including
  // the edges of the lips, eyes, brows and nose.
  for (let i = 0; i < n; i++)
    if (area[i]) area[i] = Math.min(12, (i % w ? area[i - 1] : 0) + 1, (i >= w ? area[i - w] : 0) + 1)
  for (let i = n - 1; i >= 0; i--)
    if (area[i])
      area[i] = Math.min(area[i], (i % w < w - 1 ? area[i + 1] : 0) + 1, (i < n - w ? area[i + w] : 0) + 1)
  const data = new Uint8Array(n * 3)
  data.fill(128)
  let count = 0
  for (let i = 0; i < n; i++) {
    if (!area[i]) continue
    const t = area[i] / 12
    const strength = t * t * (3 - 2 * t)
    let visible = false
    for (let c = 0; c < 3; c++) {
      const v = blend[i + n * c]
      const byte = 128 + Math.max(-127, Math.min(127, Math.round((v - 0.5) * 254 * strength)))
      data[i + c * n] = byte
      if (byte !== 128) visible = true
    }
    if (visible) count++
  }
  return { map: pack(w, h, 3, data), count }
}
const lowpass = new WeakMap<Uint8Array, Uint8Array>()
function smooth(src: Uint8Array, w: number, h: number) {
  const cached = lowpass.get(src)
  if (cached) return cached
  const dst = src.slice()
  const n = w * h
  for (let c = 0; c < 3; c++) {
    for (let y = 2; y < h - 2; y++)
      for (let x = 2; x < w - 2; x++) {
        const i = c * n + y * w + x
        dst[i] = Math.round(
          (src[i] * 4 +
            src[i - 2] +
            src[i + 2] +
            src[i - w * 2] +
            src[i + w * 2] +
            src[i - 1 - w] +
            src[i + 1 - w] +
            src[i - 1 + w] +
            src[i + 1 + w]) /
            12,
        )
      }
  }
  lowpass.set(src, dst)
  return dst
}
// The reusable packed working surface belongs to the precision renderer.
// Only the legacy ImageData path allocates a separate output.
export function applyComplexion(input: ImageData, edit: ComplexionEdit): ImageData
export function applyComplexion(input: Rgb16, edit: ComplexionEdit): Rgb16
export function applyComplexion(input: ImageData | Rgb16, edit: ComplexionEdit) {
  const packed = input.data instanceof Uint16Array
  const stride = packed ? 3 : 4
  const { width, height } = input
  let output = input
  for (const patch of edit.patches) {
    const { strength, texture } = edit.people?.[patch.face] ?? edit
    if (!strength || !patch.count) continue
    if (!packed && output === input) {
      output = new ImageData(width, height)
      output.data.set(input.data)
    }
    const { data } = output
    const left = Math.max(0, Math.round(patch.x * width)),
      top = Math.max(0, Math.round(patch.y * height))
    const dw = Math.min(width - left, Math.round(patch.w * width)),
      dh = Math.min(height - top, Math.round(patch.h * height))
    const { w, h } = patch.map,
      n = w * h
    const bytes = unpack(patch.map)
    const direct = sampleMap(bytes, w, h, dw, dh)
    const low = texture ? sampleMap(smooth(bytes, w, h), w, h, dw, dh) : null
    const retain = texture / 100,
      amount = strength / (100 * 127)
    for (let y = 0; y < dh; y++) {
      for (let x = 0, i = ((top + y) * width + left) * stride; x < dw; x++, i += stride) {
        if (!packed && !data[i + 3]) continue
        for (let c = 0; c < 3; c++) {
          const layer = direct(x, y, c * n) - 128
          if (!layer) continue
          const value = low ? layer + (low(x, y, c * n) - 128 - layer) * retain : layer
          const pixel = packed ? level(data[i + c]) : data[i + c]
          const blended = pixel + value * amount * pixel * (1 - pixel / 255)
          data[i + c] = packed ? code(blended) : blended
        }
      }
    }
  }
  return output
}
