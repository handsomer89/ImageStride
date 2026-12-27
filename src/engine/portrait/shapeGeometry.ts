import type { Point } from './types.ts'

export type XY = { x: number; y: number }
export type Landmarks = (XY | undefined)[]
export type Region = {
  center: XY
  axis: XY
  rx: number
  ry: number
  half: number
  left: number
  right: number
  top: number
  bottom: number
}
export type Field = Region & {
  dx: number
  dy: number
  sx: number
  sy: number
  lengthen: boolean
  begin: number
  end: number
  guards: Region[]
}
export type Subject = { face: boolean; fields: Field[]; guards: Region[] }

export const clamp = (t: number) => Math.min(1, Math.max(0, t))
export const amount = (v = 0) => (Number.isFinite(v) ? Math.max(-1, Math.min(1, v / 100)) : 0)
export const smooth = (t: number) => t * t * (3 - 2 * t)
export const midpoint = (a: XY, b: XY, t = 0.5) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t })
export const distance = (a: XY, b: XY) => Math.hypot(b.x - a.x, b.y - a.y)
export const along = (a: XY, b: XY, axis: XY) => (b.x - a.x) * axis.x + (b.y - a.y) * axis.y
export const normal = (a: XY, b: XY, len: number) => ({ x: (b.y - a.y) / len, y: (a.x - b.x) / len })

export function pixels(points: Point[], width: number, height: number): Landmarks {
  return points.map((p) => {
    if (p && p.x >= 0 && p.x <= 1 && p.y >= 0 && p.y <= 1 && (p.visibility ?? 1) >= 0.6)
      // Normalized coordinates start at the image edge, pixel addresses at the
      // first pixel's centre. Thus a flip maps x to width - 1 - x exactly.
      return { x: p.x * width - 0.5, y: p.y * height - 0.5 }
  })
}

// Local x points across a feature (cheek to cheek, or perpendicular to a limb).
// A nonzero half-length extends the ellipse into a capsule along local y.
export function region(center: XY, axis: XY, rx: number, ry: number, half = 0): Region {
  const ex = Math.hypot(axis.x * rx, axis.y * ry) + half * Math.abs(axis.y)
  const ey = Math.hypot(axis.y * rx, axis.x * ry) + half * Math.abs(axis.x)
  return {
    center,
    axis,
    rx,
    ry,
    half,
    left: center.x - ex,
    right: center.x + ex,
    top: center.y - ey,
    bottom: center.y + ey,
  }
}

export function field(
  subject: Subject,
  area: Region,
  dx: number,
  dy: number,
  sx = 0,
  sy = 0,
  lengthen = false,
  begin = 0,
  end = 1,
) {
  if (!(dx || dy || sx || sy) || Math.min(area.rx, area.ry) < 1.5) return
  subject.fields.push({ ...area, dx, dy, sx, sy, lengthen, begin, end, guards: [] })
}

// Limit simultaneous, opposing edits in one feature. The estimate uses
// displacement divided by its falloff radius, so independent eyes or limbs
// do not lose strength when another part of the photograph is edited.
export function limitOverlap(subject: Subject) {
  const fields = subject.fields
  if (fields.length < 3) return
  const loads = fields.map(
    (f) => Math.max(Math.abs(f.sx), Math.abs(f.sy)) + (1.8 * Math.hypot(f.dx, f.dy)) / Math.min(f.rx, f.ry),
  )
  for (const f of fields) {
    let load = 0
    for (let i = 0; i < fields.length; i++) {
      const g = fields[i]
      if (f.left < g.right && f.right > g.left && f.top < g.bottom && f.bottom > g.top) load += loads[i]
    }
    if (load <= 1.05) continue
    const factor = 1.05 / load
    f.dx *= factor
    f.dy *= factor
    f.sx *= factor
    f.sy *= factor
  }
}
