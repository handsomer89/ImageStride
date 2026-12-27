import type { HealingPoint as Point } from './stroke.ts'
import type { BrushMask } from './mask.ts'

export function containsPoint(points: Point[], point: Point) {
  let inside = false,
    prior = points[points.length - 1]
  for (const p of points) {
    if (
      p.y > point.y !== prior.y > point.y &&
      point.x < p.x + ((prior.x - p.x) * (point.y - p.y)) / (prior.y - p.y)
    )
      inside = !inside
    prior = p
  }
  return inside
}

export function bounds(points: Point[]) {
  const xs = points.map((p) => p.x),
    ys = points.map((p) => p.y)
  const left = Math.min(...xs),
    right = Math.max(...xs),
    top = Math.min(...ys),
    bottom = Math.max(...ys)
  return { left, right, top, bottom, center: { x: (left + right) / 2, y: (top + bottom) / 2 } }
}

// Constrain the whole translated outline, including at the corners of a crop.
export function clampReference(points: Point[], source: Point) {
  const first = points[0],
    { left, right, top, bottom } = bounds(points)
  return {
    x: Math.max(0, Math.min(1, first.x + Math.min(1 - right, Math.max(-left, source.x - first.x)))),
    y: Math.max(0, Math.min(1, first.y + Math.min(1 - bottom, Math.max(-top, source.y - first.y)))),
  }
}

// A two-pass chamfer distance in the existing byte mask. Feathering is
// inward only, so drawing around a neighbour never softens that neighbour.
function soften(ink: Uint8Array, w: number, h: number, width: number) {
  if (width <= 0.5) return
  const axis = Math.max(1, Math.round(255 / width)),
    diagonal = Math.round(Math.SQRT2 * axis)
  for (const sign of [1, -1]) {
    for (let y = sign > 0 ? 0 : h - 1; y >= 0 && y < h; y += sign) {
      const other = y - sign
      for (let x = sign > 0 ? 0 : w - 1; x >= 0 && x < w; x += sign) {
        const i = y * w + x
        if (!ink[i]) continue
        const prev = x - sign
        let value = ink[i]
        if (prev >= 0 && prev < w) value = Math.min(value, ink[i - sign] + axis)
        if (other >= 0 && other < h) {
          const j = other * w + x
          value = Math.min(value, ink[j] + axis)
          if (x > 0) value = Math.min(value, ink[j - 1] + diagonal)
          if (x + 1 < w) value = Math.min(value, ink[j + 1] + diagonal)
        }
        ink[i] = value
      }
    }
  }
  for (let i = 0; i < ink.length; i++)
    if (ink[i]) {
      const t = Math.max(0, (ink[i] - axis * 0.5) / 255)
      ink[i] = ink[i] === 255 ? 255 : Math.max(1, Math.round(255 * t * t * (3 - 2 * t)))
    }
}

export function lassoMask(points: Point[], width: number, height: number, feather: number): BrushMask {
  const range = bounds(points)
  const x = Math.max(0, Math.floor(range.left) - 1),
    y = Math.max(0, Math.floor(range.top) - 1)
  const w = Math.min(width, Math.ceil(range.right) + 2) - x,
    h = Math.min(height, Math.ceil(range.bottom) + 2) - y
  const ink = new Uint8Array(w * h)
  const hits: number[] = []
  for (let v = 0; v < h; v++) {
    const scan = y + v
    let prior = points[points.length - 1]
    hits.length = 0
    for (const p of points) {
      if (p.y > scan !== prior.y > scan) hits.push(p.x + ((prior.x - p.x) * (scan - p.y)) / (prior.y - p.y))
      prior = p
    }
    hits.sort((a, b) => a - b)
    for (let i = 1; i < hits.length; i += 2) {
      const start = Math.max(0, Math.ceil(hits[i - 1]) - x)
      const end = Math.min(w, Math.ceil(hits[i]) - x)
      if (end > start) ink.fill(255, v * w + start, v * w + end)
    }
  }
  const r = Math.max(1, 0.3 * Math.min(range.right - range.left, range.bottom - range.top))
  soften(ink, w, h, r * feather)
  return { x, y, w, h, ink, r }
}
