import { read, type HealingImage } from './pixels.ts'
import type { HealingStroke } from './stroke.ts'
import { lassoMask } from './lasso.ts'

export type BrushMask = {
  x: number
  y: number
  w: number
  h: number
  r: number
  ink: Uint8Array
}
export function brushRadius(image: Pick<ImageData, 'width' | 'height'>, value: number) {
  return Math.max(1, value * Math.min(image.width, image.height))
}

// A continuous chain of capsules. Each segment contributes its maximum
// coverage, so changing input device or pointer speed cannot darken a dab.
export function brushMask(image: Pick<ImageData, 'width' | 'height'>, stroke: HealingStroke): BrushMask {
  const { width, height } = image
  const r = brushRadius(image, stroke.radius)
  const points = stroke.points.map((p) => ({ x: p.x * width - 0.5, y: p.y * height - 0.5 }))
  if (stroke.lasso) return lassoMask(points, width, height, stroke.feather)
  const xs = points.map((p) => p.x),
    ys = points.map((p) => p.y)
  const left = Math.max(0, Math.floor(Math.min(...xs) - r) - 1)
  const top = Math.max(0, Math.floor(Math.min(...ys) - r) - 1)
  const right = Math.min(width - 1, Math.ceil(Math.max(...xs) + r) + 1)
  const bottom = Math.min(height - 1, Math.ceil(Math.max(...ys) + r) + 1)
  const w = right - left + 1,
    h = bottom - top + 1
  const ink = new Uint8Array(w * h)
  const inner = r * (1 - stroke.feather)
  const inner2 = inner * inner,
    r2 = r * r
  let start = points[0]
  for (let i = points.length > 1 ? 1 : 0; i < points.length; i++) {
    const end = points[i]
    const dx = end.x - start.x,
      dy = end.y - start.y,
      length2 = dx * dx + dy * dy
    const y0 = Math.max(top, Math.ceil(Math.min(start.y, end.y) - r))
    const y1 = Math.min(bottom, Math.floor(Math.max(start.y, end.y) + r))
    for (let y = y0; y <= y1; y++) {
      // Clip to the current row before projection. Diagonal strokes do
      // work proportional to the brush sweep instead of its bounding box.
      const yDiff = y - start.y
      const t0 = dy ? (yDiff - r) / dy : 0,
        t1 = dy ? (yDiff + r) / dy : 1
      const a = start.x + Math.max(0, Math.min(t0, t1)) * dx
      const b = start.x + Math.min(1, Math.max(t0, t1)) * dx
      const x0 = Math.max(left, Math.ceil(Math.min(a, b) - r))
      const x1 = Math.min(right, Math.floor(Math.max(a, b) + r))
      for (let x = x0, k = (y - top) * w + x0 - left; x <= x1; x++, k++) {
        if (ink[k] === 255) continue
        const xDiff = x - start.x
        const t = length2 ? Math.max(0, Math.min(1, (xDiff * dx + yDiff * dy) / length2)) : 0
        const d = (xDiff - dx * t) ** 2 + (yDiff - dy * t) ** 2
        if (d > r2) continue
        if (d <= inner2) ink[k] = 255
        else {
          const f = (r - Math.sqrt(d)) / (r - inner)
          ink[k] = Math.max(ink[k], Math.round(255 * f * f * (3 - 2 * f)))
        }
      }
    }
    start = end
  }
  return { x: left, y: top, w, h, r, ink }
}

// Only pixels on the outside of the selection can constrain the blend.
// Hidden RGB in a transparent region cannot supply colour to a nearby edge.
export function eachEdge(
  image: HealingImage,
  mask: BrushMask,
  visit: (x: number, y: number, index: number) => void,
) {
  const { w, h, x: left, y: top, ink } = mask
  for (let y = 0, k = 0; y < h; y++) {
    for (let x = 0; x < w; x++, k++) {
      if (
        ink[k] ||
        !(
          (x > 0 && ink[k - 1]) ||
          (x + 1 < w && ink[k + 1]) ||
          (y > 0 && ink[k - w]) ||
          (y + 1 < h && ink[k + w])
        )
      )
        continue
      const i = 4 * ((top + y) * image.width + left + x)
      if (read(image, i + 3)) visit(left + x, top + y, i)
    }
  }
}
export function marked(mask: BrushMask, x: number, y: number) {
  const u = x - mask.x,
    v = y - mask.y
  return u >= 0 && u < mask.w && v >= 0 && v < mask.h && !!mask.ink[v * mask.w + u]
}
