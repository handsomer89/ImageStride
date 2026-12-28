import type { Point } from '../types.ts'
import { direction, type Area } from './area.ts'

// Follow the lower arc in face-local coordinates. Point 152 is the chin and
// the cheek-to-cheek span is one unit. Mirror/roll never imply a fixed "down".
const outline = [172, 150, 176, 152, 400, 379, 397]
const anchors = [10, 234, 454, 33, 263, 5, 17, ...outline]
type Bounds = { left: number; right: number; top: number; bottom: number }

function exclusion(other: Point[], width: number, height: number): Bounds | undefined {
  const top = other?.[10],
    chin = other?.[152],
    l = other?.[234],
    r = other?.[454]
  if (!top || !chin || !l || !r) return
  const size = Math.hypot((r.x - l.x) * width, (r.y - l.y) * height)
  if (!Number.isFinite(size) || size < 1) return
  const xs = [top.x, l.x, r.x, chin.x + (chin.x - top.x) * 0.36]
  const ys = [top.y, l.y, r.y, chin.y + (chin.y - top.y) * 0.36]
  // The extrema of a tilted face need not be the four axial landmarks.
  for (let i = 0; i < Math.min(other.length, 478); i++) {
    const point = other[i]
    if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) continue
    xs.push(point.x)
    ys.push(point.y)
  }
  return {
    left: Math.min(...xs) * width - size * 0.08,
    right: Math.max(...xs) * width + size * 0.08,
    top: Math.min(...ys) * height - size * 0.08,
    bottom: Math.max(...ys) * height + size * 0.08,
  }
}

export function jawFrame(
  { width, height }: Pick<ImageData, 'width' | 'height'>,
  area: Pick<Area, 'size' | 'points' | 'left' | 'top'>,
  original: Point[],
  faces: { points: Point[] }[],
) {
  const { size, points } = area
  if (
    size < 52 ||
    anchors.some((id) => {
      const p = original[id]
      return !p || !(p.x >= 0 && p.x <= 1 && p.y >= 0 && p.y <= 1 && (p.visibility ?? 1) >= 0.65)
    })
  )
    return
  const axis = direction(points[234], points[454])
  const origin = points[152]
  const sign = axis.x * (origin.y - points[10].y) > axis.y * (origin.x - points[10].x) ? 1 : -1
  const down = { x: -axis.y * sign, y: axis.x * sign }
  const u = (p: Point) => ((p.x - origin.x) * axis.x + (p.y - origin.y) * axis.y) / size
  const v = (p: Point) => ((p.x - origin.x) * down.x + (p.y - origin.y) * down.y) / size
  const span = u(points[263]) - u(points[33])
  // Reject a turned face, a collapsed cheek, or a displaced lower arc.
  if (
    span < 0.36 ||
    span > 0.94 ||
    Math.abs(u(points[5])) > 0.14 ||
    Math.abs(u(points[17])) > 0.13 ||
    Math.abs(u(points[234]) + 0.5) > 0.14 ||
    v(points[17]) > -0.06 ||
    v(points[17]) < -0.49 ||
    v(points[10]) > -0.73 ||
    v(points[10]) < -1.9
  )
    return
  const arc = outline.map((id) => ({ x: u(points[id]), y: v(points[id]) }))
  if (arc[0].x > -0.22 || arc[6].x < 0.22) return
  for (let i = 1; i < arc.length; i++) {
    const dx = arc[i].x - arc[i - 1].x,
      dy = arc[i].y - arc[i - 1].y
    if (dx < 0.014 || dx > 0.25 || Math.abs(dy) > 2.6 * dx || (i <= 3 ? dy : -dy) < -0.035) return
  }
  function jaw(x: number) {
    let i = 1
    while (i < 6 && x > arc[i].x) i++
    const a = arc[i - 1],
      b = arc[i]
    return a.y + (b.y - a.y) * Math.max(0, Math.min(1, (x - a.x) / (b.x - a.x)))
  }
  if (Math.abs(jaw(-0.2) - jaw(0.2)) > 0.12) return
  const cx = origin.x + area.left - 0.5,
    cy = origin.y + area.top - 0.5
  const X = (x: number, y: number) => cx + (axis.x * x + down.x * y) * size
  const Y = (x: number, y: number) => cy + (axis.y * x + down.y * y) * size
  const half = Math.min(0.29, -arc[0].x, arc[6].x)
  const first = Math.min(...arc.map((p) => p.y))
  // A cut through the underside of the jaw is insufficient evidence for
  // the neck. A lower crop can still use the visible part of the neck.
  for (const x of [-0.12, 0.12]) {
    const h = X(x, 0.12),
      k = Y(x, 0.12)
    if (h < 0 || h >= width || k < 0 || k >= height) return
  }
  const extent = (at: typeof X) => [at(-half, first), at(half, first), at(-half, 0.5), at(half, 0.5)]
  const xs = extent(X),
    ys = extent(Y)
  const left = Math.max(0, Math.floor(Math.min(...xs)))
  const top = Math.max(0, Math.floor(Math.min(...ys)))
  const right = Math.min(width, Math.ceil(Math.max(...xs)) + 1)
  const bottom = Math.min(height, Math.ceil(Math.max(...ys)) + 1)
  const blockers: Bounds[] = []
  for (const face of faces) {
    if (!face || face.points === original) continue
    const box = exclusion(face.points, width, height)
    if (box && box.left < right && box.right > left && box.top < bottom && box.bottom > top)
      blockers.push(box)
  }
  function protectedAt(x: number, y: number) {
    for (const b of blockers) if (x >= b.left && x <= b.right && y >= b.top && y <= b.bottom) return true
    return false
  }
  return { left, right, top, bottom, axis, down, cx, cy, size, half, jaw, X, Y, protectedAt }
}
export type JawFrame = NonNullable<ReturnType<typeof jawFrame>>
