import { portraitDefaults, type Body, type Point, type Shape } from './types.ts'
import { body } from './bodyShape.ts'
import { face } from './faceShape.ts'
import {
  clamp,
  limitOverlap,
  pixels,
  smooth,
  type Field,
  type Region,
  type Subject,
} from './shapeGeometry.ts'

export type Portrait<T> = { points: Point[]; params: T }
export type MeshCell<T> = (x: number, y: number, step: number, top: Float32Array, bottom: Float32Array, k: number) => T

// Use the same geometric checks to populate controls and validate batch changes.
export function supportedFace(points: Point[], width: number, height: number, key: keyof Shape) {
  return !!face(pixels(points, width, height), { ...portraitDefaults, [key]: 100 })?.fields.length
}
export function supportedBody(points: Point[], width: number, height: number, key: keyof Body) {
  return !!body(pixels(points, width, height), { ...portraitDefaults, [key]: 100 })?.fields.length
}

// Unit squared distance in a rotated ellipse or capsule.
function distance2(area: Region, u: number, v: number) {
  const dy = Math.max(0, Math.abs(v) - area.half)
  return (u * u) / (area.rx * area.rx) + (dy * dy) / (area.ry * area.ry)
}

function protection(areas: Region[], x: number, y: number) {
  let weight = 1
  for (const area of areas) {
    const dx = x - area.center.x,
      dy = y - area.center.y
    const { x: ax, y: ay } = area.axis
    const q = distance2(area, dx * ax + dy * ay, dy * ax - dx * ay)
    if (q < 0.62) return 0
    if (q < 1) weight *= smooth((q - 0.62) / 0.38)
  }
  return weight
}

// Evaluate only the local support of each field. Falloff and its first
// derivative vanish at the boundary, including the ends of bent limbs.
function displacements(row: Float32Array, y: number, step: number, origin: number, fields: Field[]) {
  row.fill(0)
  for (const f of fields) {
    if (y < f.top || y > f.bottom) continue
    const start = Math.max(0, Math.ceil((f.left - origin) / step))
    const end = Math.min(row.length / 2 - 1, Math.floor((f.right - origin) / step))
    const { x: ax, y: ay } = f.axis
    const dy = y - f.center.y
    for (let i = start; i <= end; i++) {
      const x = origin + i * step,
        dx = x - f.center.x
      const u = dx * ax + dy * ay,
        v = dy * ax - dx * ay
      const q = distance2(f, u, v)
      if (q >= 1) continue
      const weight = smooth(1 - q) * protection(f.guards, x, y)
      const du = f.dx + f.sx * u
      const dv = f.lengthen
        ? f.dy * smooth(clamp((0.5 + v / (2 * f.half) - f.begin) / (f.end - f.begin)))
        : f.dy + f.sy * v
      row[2 * i] += (du * ax - dv * ay) * weight
      row[2 * i + 1] += (du * ay + dv * ax) * weight
    }
  }
}

// Bilinear interpolation with premultiplied alpha prevents colour fringes on
// transparent images. All active controls are combined before this single sample.
export function sampleWarp(src: ImageData, dst: Uint8ClampedArray, i: number, x: number, y: number) {
  const { width, height, data } = src
  x = Math.max(0, Math.min(width - 1, x))
  y = Math.max(0, Math.min(height - 1, y))
  const ix = Math.floor(x),
    iy = Math.floor(y)
  x -= ix
  y -= iy
  const a = 4 * (iy * width + ix)
  const b = ix + 1 < width ? a + 4 : a
  const stride = iy + 1 < height ? 4 * width : 0
  const c = a + stride,
    d = b + stride
  const wa = (1 - x) * (1 - y) * data[a + 3],
    wb = x * (1 - y) * data[b + 3]
  const wc = (1 - x) * y * data[c + 3],
    wd = x * y * data[d + 3]
  const alpha = wa + wb + wc + wd
  dst[i + 3] = alpha
  for (let k = 0; k < 3; k++) {
    dst[i + k] = alpha
      ? (data[a + k] * wa + data[b + k] * wb + data[c + k] * wc + data[d + k] * wd) / alpha
      : 0
  }
}

/** Pass unedited neighbours too. Their landmarks define protected regions. */
export function sculpt(
  input: ImageData,
  faces: Portrait<Shape>[],
  bodies: Portrait<Body>[],
  sample = sampleWarp,
): ImageData {
  const { width, height } = input
  const trace = sculptField(width, height, faces, bodies)
  if (!trace) return input
  let result: ImageData | undefined
  trace(0, height, (pixel, x, y) => {
    if (!result) {
      result = new ImageData(width, height)
      result.data.set(input.data)
    }
    sample(input, result.data, pixel * 4, x, y)
  })
  return result ?? input
}

// Share the exact inverse coordinates and overlap protection with RGB16.
// The displacement mesh stays aligned to the full, oriented photograph even
// when a stripe starts inside a mesh cell.
export function sculptField(
  width: number,
  height: number,
  faces: Portrait<Shape>[],
  bodies: Portrait<Body>[],
  minimumStep = 1,
) {
  const subjects: Subject[] = []
  for (const f of faces) {
    const s = face(pixels(f.points, width, height), f.params)
    if (s) subjects.push(s)
  }
  for (const b of bodies) {
    const s = body(pixels(b.points, width, height), b.params)
    if (s) subjects.push(s)
  }
  const fields: Field[] = []
  for (const subject of subjects) {
    limitOverlap(subject)
    for (const f of subject.fields) {
      for (const other of subjects) {
        if (subject === other || (subject.face && !other.face)) continue
        for (const g of other.guards) {
          if (f.left < g.right && f.right > g.left && f.top < g.bottom && f.bottom > g.top) f.guards.push(g)
        }
      }
      fields.push(f)
    }
  }
  if (!fields.length) return
  // Stream two rows of the deformation mesh instead of allocating full-size
  // displacement maps. Small eyes/lips need closer samples than a whole torso.
  const step = Math.max(1, Math.min(12, Math.floor(Math.min(...fields.map((f) => Math.min(f.rx, f.ry))) / 8)))
  if (step < minimumStep) return
  // Centre the mesh on both axes so partially filled edge cells are symmetric.
  const offset = (n: number) => (n - 1 - Math.ceil((n - 1) / step) * step) / 2
  const x0 = offset(width),
    y0 = offset(height)
  const first = y0 + Math.max(0, Math.floor((Math.min(...fields.map((f) => f.top)) - y0) / step)) * step
  const last = Math.min(height, y0 + Math.ceil((Math.max(...fields.map((f) => f.bottom)) - y0) / step) * step)
  let row = new Float32Array((Math.ceil((width - x0) / step) + 1) * 2)
  let next = new Float32Array(row.length)
  return (start: number, end: number, sample: (pixel: number, x: number, y: number) => void,
    left = 0, rightEdge = width, cell?: MeshCell<boolean>) => {
    const begin = first + Math.max(0, Math.floor((start - first) / step)) * step
    const stop = Math.min(end, last)
    if (begin >= stop) return
    displacements(row, begin, step, x0, fields)
    for (let y = begin; y < stop; y += step) {
      displacements(next, y + step, step, x0, fields)
      for (let x = x0, k = 0; x < rightEdge; x += step, k += 2) {
        if (x + step <= left) continue
        if (
          !(
            row[k] ||
            row[k + 1] ||
            row[k + 2] ||
            row[k + 3] ||
            next[k] ||
            next[k + 1] ||
            next[k + 2] ||
            next[k + 3]
          )
        )
          continue
        // A consumer may handle the whole cell before these two rows advance.
        if (cell?.(x, y, step, row, next, k)) continue
        const right = Math.min(x + step, rightEdge),
          bottom = Math.min(y + step, stop)
        for (let py = Math.max(start, Math.ceil(y)); py < bottom; py++) {
          const s = (py - y) / step
          const dx = row[k] + (next[k] - row[k]) * s
          const dy = row[k + 1] + (next[k + 1] - row[k + 1]) * s
          const slopeX = (row[k + 2] + (next[k + 2] - row[k + 2]) * s - dx) / step
          const slopeY = (row[k + 3] + (next[k + 3] - row[k + 3]) * s - dy) / step
          for (let px = Math.max(left, Math.ceil(x)); px < right; px++) {
            const u = dx + slopeX * (px - x),
              v = dy + slopeY * (px - x)
            if (u || v) sample(py * width + px, px - u, py - v)
          }
        }
      }
      const old = row
      row = next
      next = old
    }
  }
}
