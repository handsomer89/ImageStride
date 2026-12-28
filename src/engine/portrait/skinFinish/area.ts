import { precisionAmount, type PortraitData, type PortraitImage } from '../pixels.ts'
import type { FinishKey, Point, Skin } from '../types.ts'
import { clamp, distance as dist, smooth } from '../shapeGeometry.ts'
export { clamp, dist }
export { midpoint as mix } from '../shapeGeometry.ts'
export const fade = (v: number) => smooth(clamp(v))

export const SKIN = 1,
  EYE = 2,
  TEETH = 3,
  LIP = 4,
  BROW = 5,
  NOSE = 6,
  LID = 7
export type Area = {
  w: number
  h: number
  left: number
  top: number
  size: number
  mask: Uint8Array
  points: Point[]
}
export type Face = {
  input: PortraitImage
  out: PortraitData
  area: Area
  amount: (key: FinishKey) => number
  // Unit vectors in image space. Down follows the chin, also after a flip.
  right: Point
  down: Point
}

export const luma = (r: number, g: number, b: number) => 0.299 * r + 0.587 * g + 0.114 * b
export const brightness = (data: PortraitData, i: number) => luma(data[i], data[i + 1], data[i + 2])
export const offset = (p: Point, axis: Point, length: number) => ({
  x: p.x + axis.x * length,
  y: p.y + axis.y * length,
})
export const direction = (a: Point, b: Point) => {
  const d = dist(a, b)
  return { x: (b.x - a.x) / d, y: (b.y - a.y) / d }
}
export function faceContext(
  input: PortraitImage,
  out: PortraitData,
  area: Area,
  params: Partial<Skin>,
): Face {
  const { points: p } = area
  const right = direction(p[234], p[454])
  const sign = right.x * (p[152].y - p[10].y) - right.y * (p[152].x - p[10].x) > 0 ? 1 : -1
  const down = { x: -right.y * sign, y: right.x * sign }
  return { input, out, area, amount: (key) => clamp((params[key] || 0) / 100), right, down }
}

// Sample only within one protected class. Never average a pupil into
// the eyelid, lips into the mouth or a transparent edge into a feature.
export function sample(f: Face, x: number, y: number, label: number): number {
  const a = f.area
  x = Math.round(x)
  y = Math.round(y)
  if (x < 0 || x >= a.w || y < 0 || y >= a.h || a.mask[y * a.w + x] !== label) return -1
  const i = 4 * ((a.top + y) * f.input.width + a.left + x)
  return f.input.data[i + 3] === 255 ? brightness(f.input.data, i) : -1
}

export function edgeWeight(
  { w, h, mask }: Area,
  x: number,
  y: number,
  k: number,
  label: number,
  radius: number,
) {
  if (x < radius || y < radius || x + radius >= w || y + radius >= h) return 0
  const border = radius * w
  if (
    mask[k - radius] === label &&
    mask[k + radius] === label &&
    mask[k - border] === label &&
    mask[k + border] === label
  )
    return 1
  // At full resolution a hard band around a lip or brow is conspicuous.
  // Only walk inward where the coarse test actually found an edge.
  for (let step = 1; step <= radius; step++) {
    const dy = step * w
    if (
      mask[k - step] !== label ||
      mask[k + step] !== label ||
      mask[k - dy] !== label ||
      mask[k + dy] !== label
    ) {
      const t = step / (radius + 1)
      return t * t * (3 - 2 * t)
    }
  }
  return 1
}

// Preserve hue when lifting/reducing luminance near gamut limits.
export function dodge(out: PortraitData, i: number, amount: number) {
  const delta = precisionAmount(out,
    Math.max(
      -Math.min(out[i], out[i + 1], out[i + 2]),
      Math.min(255 - Math.max(out[i], out[i + 1], out[i + 2]), amount),
    ),
  )
  out[i] += delta
  out[i + 1] += delta
  out[i + 2] += delta
}
