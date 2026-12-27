import { paint, type BrushStroke } from '../masks/brush.ts'
import type { MatteQuality } from '../masks/background.ts'
import { pack, sampleMap, transformMap, unpack, type Raster } from '../masks/raster.ts'

export type GuardSettings = {
  enabled: boolean
  quality: MatteQuality
  strength: number
  range?: number
  manual: boolean
}
export type GuardEdit = GuardSettings & {
  /** Auto-only masks expire when the last shape control is reset. */
  automatic?: true
  /** 255 is the movable portrait, 0 is the stationary background. */
  matte: Raster
  /** Additional, independent lock. 255 holds the pixel in place. */
  freeze?: Raster
}
export const guardDefaults = {
  enabled: true,
  quality: 'matte',
  strength: 100,
  range: 0,
  manual: true,
} satisfies GuardSettings

export function guardConfig({ enabled, quality, strength, range = 0, manual }: GuardEdit): GuardSettings {
  return { enabled, quality, strength, range, manual }
}

export function transformGuard(guard: GuardEdit, rotate: boolean): GuardEdit {
  const result: GuardEdit = { ...guard, matte: transformMap(guard.matte, rotate) }
  if (guard.freeze) result.freeze = transformMap(guard.freeze, rotate)
  return result
}

export function paintGuard(guard: GuardEdit, stroke: BrushStroke, freeze = false): GuardEdit {
  if (!stroke.points.length || (freeze && !guard.freeze && stroke.mode === 'remove')) return guard
  const prior = freeze ? guard.freeze : guard.matte
  const { w, h } = prior ?? guard.matte
  const data = prior ? unpack(prior).slice() : new Uint8Array(w * h)
  paint(data, w, h, stroke)
  const { automatic: _automatic, ...manual } = guard
  if (!freeze) return { ...manual, matte: pack(w, h, 1, data) }
  if (stroke.mode === 'remove' && !data.some(Boolean)) {
    const { freeze: _empty, ...rest } = manual
    return rest
  }
  return { ...manual, freeze: pack(w, h, 1, data) }
}

export const unit = (v: number) => Math.max(0, Math.min(1, v))

const cached = new WeakMap<Raster, { range: number; data: Uint8Array }>()
// Grow the protected area by eroding the moving matte (or vice versa).
// Interpolating fractional radii keeps corrections continuous on small masks.
export function contour(guard: GuardEdit) {
  const { matte } = guard
  if (matte.planes !== 1) throw Error('背景保护需要单通道人物蒙版')
  const range = Math.max(-100, Math.min(100, guard.range || 0))
  const raw = unpack(matte)
  if (!range) return raw
  const previous = cached.get(matte)
  if (previous?.range === range) return previous.data
  const { w, h } = matte
  const radius = Math.min(w, h) * Math.abs(range) * 0.00012
  const step = Math.floor(radius),
    extra = radius - step
  const min = range > 0
  function axis(data: Uint8Array, rows: number, length: number, next: number, stride: number) {
    const result = new Uint8Array(w * h)
    for (let r = 0; r < rows; r++) {
      const start = r * next
      for (let j = 0, i = start; j < length; j++, i += stride) {
        let center = data[i]
        const lo = start + Math.max(0, j - step) * stride
        const hi = start + Math.min(length - 1, j + step) * stride
        for (let s = lo; s <= hi; s += stride)
          center = min ? Math.min(center, data[s]) : Math.max(center, data[s])
        const prev = j > step ? data[lo - stride] : center
        const after = j + step + 1 < length ? data[hi + stride] : center
        const full = min ? Math.min(prev, center, after) : Math.max(prev, center, after)
        result[i] = Math.round(center + (full - center) * extra)
      }
    }
    return result
  }
  const data = axis(axis(raw, h, w, w, 1), w, h, 1, w)
  cached.set(matte, { range, data })
  return data
}

/** Both overlays use the pre-warp coordinates of the brush and the stored mask. */
export function showGuard(input: ImageData, guard: GuardEdit, freeze = false) {
  const { width, height, data } = input
  if (freeze && !guard.freeze) return input
  const { w, h } = freeze ? guard.freeze! : guard.matte
  const read = sampleMap(freeze ? unpack(guard.freeze!) : contour(guard), w, h, width, height)
  const output = new ImageData(width, height)
  const dst = output.data
  dst.set(data)
  const color = freeze ? [255, 48, 65] : [39, 196, 255]
  for (let y = 0, i = 0; y < height; y++)
    for (let x = 0; x < width; x++, i += 4) {
      if (!data[i + 3]) continue
      const amount = (0.52 * read(x, y)) / 255
      if (amount) for (let c = 0; c < 3; c++) dst[i + c] += (color[c] - data[i + c]) * amount
    }
  return output
}
