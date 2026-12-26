import { sampleMap, unpack, type Raster } from '../masks/raster.ts'
import type { Point } from '../portrait/types.ts'

export const clamp = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x)
export function smooth(x: number) {
  x = clamp(x)
  return x * x * (3 - 2 * x)
}
export type Grid = { width: number; height: number }
export type Relief = Grid & { z: Float32Array; dx: Float32Array; dy: Float32Array }
export type Reader = (x: number, y: number) => number

export function grid(width: number, height: number): Grid {
  const ratio = Math.min(1, 512 / Math.max(width, height))
  return { width: Math.max(1, Math.round(ratio * width)), height: Math.max(1, Math.round(ratio * height)) }
}

export function mapReader(map: Raster, { width, height }: Grid): Reader {
  if (map.planes !== 1) throw Error('光影需要单通道的深度图或蒙版')
  return sampleMap(unpack(map), map.w, map.h, width, height)
}

// A bilateral stencil removes 8-bit depth stair steps without connecting
// objects at two distant depths. Use one-sided derivatives near silhouettes.
function rangeWeight(delta: number) {
  const n = delta * 13
  return 1 / (1 + n * n * n * n)
}
function derivative(z: Float32Array, i: number, step: number, pos: number, length: number) {
  const a = Math.min(2, pos),
    b = Math.min(2, length - 1 - pos)
  const left = z[i] - z[i - a * step],
    right = z[i + b * step] - z[i]
  const wa = rangeWeight(left),
    wb = rangeWeight(right)
  return (left * wa + right * wb) / Math.max(0.2, a * wa + b * wb)
}

// One proxy cached per renderer. A WeakMap keyed by project assets would keep
// an extra set of normals for every picture the user has adjusted.
let previous: { map: Raster; surface: Relief } | undefined

export function estimateRelief(map: Raster, { width: w, height: h }: Grid): Relief {
  const cached = previous?.surface
  if (previous?.map === map && cached?.width === w && cached.height === h) return cached
  const read = mapReader(map, { width: w, height: h })
  const n = w * h,
    raw = new Float32Array(n),
    z = new Float32Array(n)
  const dx = new Float32Array(n),
    dy = new Float32Array(n)
  for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i++) raw[i] = read(x, y) / 255
  for (let y = 0, i = 0; y < h; y++)
    for (let x = 0; x < w; x++, i++) {
      let sum = 0,
        weight = 0
      for (let py = Math.max(0, y - 2); py <= Math.min(h - 1, y + 2); py++) {
        const sy = 3 - Math.abs(py - y)
        for (let px = Math.max(0, x - 2); px <= Math.min(w - 1, x + 2); px++) {
          const v = raw[py * w + px]
          const a = sy * (3 - Math.abs(px - x)) * rangeWeight(v - raw[i])
          sum += v * a
          weight += a
        }
      }
      z[i] = sum / weight
    }
  for (let y = 0, i = 0; y < h; y++)
    for (let x = 0; x < w; x++, i++) {
      dx[i] = -derivative(z, i, 1, x, w)
      dy[i] = -derivative(z, i, w, y, h)
    }
  const surface = { width: w, height: h, z, dx, dy }
  previous = { map, surface }
  return surface
}

export function reliefDepth(width: number, height: number, amount: number) {
  return (Math.max(width, height) * 0.31 * amount) / 100
}

// CPU diagnostic thumbnail. Normals are expressed in oriented screen axes.
export function reliefGuide(map: Raster, size: Grid, amount: number, normal: boolean) {
  const { width, height } = size
  const frame = new ImageData(width, height)
  const shape = estimateRelief(map, grid(width, height))
  const scale = reliefDepth(shape.width, shape.height, amount)
  const out = frame.data
  for (let i = 0; i < width * height; i++) {
    const x = Math.floor((((i % width) + 0.5) * shape.width) / width)
    const y = Math.floor(((Math.floor(i / width) + 0.5) * shape.height) / height)
    const j = y * shape.width + x
    if (normal) {
      const nx = shape.dx[j] * scale,
        ny = shape.dy[j] * scale
      const size = 127.5 / Math.sqrt(nx * nx + ny * ny + 1)
      out[4 * i] = 127.5 + nx * size
      out[4 * i + 1] = 127.5 + ny * size
      out[4 * i + 2] = 127.5 + size
    } else {
      out[4 * i] = out[4 * i + 1] = out[4 * i + 2] = shape.z[j] * 255
    }
    out[4 * i + 3] = 255
  }
  return frame
}

// Sweep the light-space horizon toward the viewer's opposite screen edge.
// Each height sample interrupts every ray behind it until the ray clears the
// obstacle. Unlike stepping sparsely along a ray, this does not skip narrow
// blockers, and needs only two scanlines per direction. Symmetric side rays
// and distance-dependent penumbrae approximate an extended light source.
export function castShadows(
  shape: Relief,
  scale: number,
  angle: number,
  elevation: number,
  softness: number,
) {
  const { width: w, height: h, z } = shape
  const out = new Float32Array(w * h)
  const edge = Math.max(w, h)
  const bias = edge * 0.0027
  let horizon = new Float32Array(edge),
    next = new Float32Array(edge)
  let distance = new Float32Array(edge),
    nextDistance = new Float32Array(edge)
  const tangent = Math.tan(elevation)
  function sweep(theta: number, weight: number) {
    const dx = Math.cos(theta),
      dy = Math.sin(theta)
    const horizontal = Math.abs(dx) + 1e-10 >= Math.abs(dy)
    const main = horizontal ? dx : dy,
      side = horizontal ? dy : dx
    const travel = 1 / Math.abs(main)
    const increment = travel * tangent
    const tilt = Math.abs(side) * travel
    const length = horizontal ? w : h,
      rows = horizontal ? h : w
    const stride = horizontal ? 1 : w,
      step = horizontal ? w : 1
    const start = main >= 0 ? length - 1 : 0
    const forward = main >= 0 ? -1 : 1
    const offset = side >= 0 ? 1 : -1
    let shift = 0
    for (let line = 0; line < length; line++) {
      const projected = Math.floor(line * tilt + 0.50000001)
      const move = offset * (projected - shift)
      shift = projected
      for (let j = 0, i = (start + line * forward) * stride; j < rows; j++, i += step) {
        const prev = j + move
        const level = z[i] * scale
        const incoming = line && prev >= 0 && prev < rows ? horizon[prev] - increment : -Infinity
        if (incoming <= level) {
          next[j] = level
          nextDistance[j] = 0
        } else {
          const d = distance[prev] + travel
          nextDistance[j] = d
          next[j] = incoming
          const penumbra = edge * 0.003 + softness * (0.009 * edge + d * 0.62)
          out[i] += weight * smooth((incoming - level - bias) / penumbra)
        }
      }
      const old = horizon,
        oldDistance = distance
      horizon = next
      distance = nextDistance
      next = old
      nextDistance = oldDistance
    }
  }
  if (softness <= 0) sweep(angle, 1)
  else {
    sweep(angle, 0.5)
    sweep(angle - softness * 0.16, 0.25)
    sweep(angle + softness * 0.16, 0.25)
  }
  return out
}

export type FaceField = {
  mask: Uint8Array
  dx: Float32Array
  dy: Float32Array
}

const oval = [10, 338, 297, 284, 389, 454, 361, 397, 379, 400, 152, 176, 150, 172, 132, 234, 162, 54, 67, 109]
const present = (p: Point) => Number.isFinite(p?.x) && Number.isFinite(p?.y)

// Fit each face to its own rotated outline. A soft model of cheek and nasal
// curvature augments the low-resolution monocular map only for face lights.
// It does not classify skin by colour or use identity embeddings.
export function faceSurface({ width: w, height: h }: Grid, faces: Point[][]): FaceField {
  const result = { mask: new Uint8Array(w * h), dx: new Float32Array(w * h), dy: new Float32Array(w * h) }
  for (const face of faces) {
    if (![10, 152, 234, 454].every((i) => present(face[i]))) continue
    const top = face[10],
      chin = face[152],
      left = face[234],
      right = face[454]
    const vx = (right.x - left.x) * w,
      vy = (right.y - left.y) * h
    const hx = (chin.x - top.x) * w,
      hy = (chin.y - top.y) * h
    const a = 0.5 * Math.hypot(vx, vy),
      b = 0.5 * Math.hypot(hx, hy)
    if (a < 1.5 || b < 1.5 || Math.max(a, b) > 2 * Math.max(w, h)) continue
    const cx = ((left.x + right.x) * 0.28 + (top.x + chin.x) * 0.22) * w
    const cy = ((left.y + right.y) * 0.28 + (top.y + chin.y) * 0.22) * h
    const ux = (0.5 * vx) / a,
      uy = (0.5 * vy) / a
    const tx = (0.5 * hx) / b,
      ty = (0.5 * hy) / b
    const determinant = ux * ty - uy * tx
    if (Math.abs(determinant) < 0.35) continue
    const length = Math.ceil(1.25 * Math.max(a, b))
    const nose = face[1]
    const hasNose = present(nose)
    const nx = hasNose ? nose.x * w : cx,
      ny = hasNose ? nose.y * h : cy
    // Outline feathering follows the actual mesh instead of a fixed face box.
    const points = oval
      .map((i) => face[i])
      .filter(present)
      .map((p) => ({ x: p.x * w, y: p.y * h }))
    let area = 0
    for (let i = 0; i < points.length; i++) {
      const p = points[i],
        q = points[(i + 1) % points.length]
      area += p.x * q.y - q.x * p.y
    }
    const outline = points.length >= 14 && Math.abs(area) > 1.7 * a * b
    const xs: number[] = []
    const minX = Math.max(0, Math.floor(cx - length))
    const maxX = Math.min(w - 1, Math.ceil(cx + length))
    const minY = Math.max(0, Math.floor(cy - length))
    const maxY = Math.min(h - 1, Math.ceil(cy + length))
    const sw = maxX - minX + 1,
      sh = maxY - minY + 1
    if (sw <= 0 || sh <= 0) continue
    const shape = new Float32Array(sw * sh)
    if (outline) {
      for (let y = minY; y <= maxY; y++) {
        xs.length = 0
        const row = y + 0.5
        let prev = points[points.length - 1]
        for (const p of points) {
          if (p.y > row !== prev.y > row) xs.push(prev.x + ((p.x - prev.x) * (row - prev.y)) / (p.y - prev.y))
          prev = p
        }
        xs.sort((l, r) => l - r)
        for (let j = 1; j < xs.length; j += 2) {
          const from = Math.max(minX, Math.ceil(xs[j - 1] - 0.5)),
            to = Math.min(maxX + 1, Math.ceil(xs[j] - 0.5))
          if (to > from) shape.fill(1e6, (y - minY) * sw + from - minX, (y - minY) * sw + to - minX)
        }
      }
      // Chamfer distance measured inside the jaw, with a feather that scales
      // with this person's face rather than the size of the whole photograph.
      for (let y = 0, i = 0; y < sh; y++)
        for (let x = 0; x < sw; x++, i++)
          if (shape[i]) shape[i] = 1 + Math.min(x ? shape[i - 1] : 0, y ? shape[i - sw] : 0)
      for (let y = sh - 1, i = sw * sh - 1; y >= 0; y--)
        for (let x = sw - 1; x >= 0; x--, i--)
          if (shape[i])
            shape[i] = Math.min(
              shape[i],
              1 + Math.min(x + 1 < sw ? shape[i + 1] : 0, y + 1 < sh ? shape[i + sw] : 0),
            )
    }
    for (let y = minY; y <= maxY; y++)
      for (let x = minX; x <= maxX; x++) {
        const i = y * w + x
        const dx = x + 0.5 - cx,
          dy = y + 0.5 - cy
        const qx = (dx * ty - dy * tx) / (a * determinant),
          qy = (dy * ux - dx * uy) / (b * determinant)
        const r = qx * qx + qy * qy
        const weight = outline
          ? smooth((shape[(y - minY) * sw + x - minX] - 0.5) / Math.max(1, 0.23 * a))
          : smooth((1 - r) / 0.45)
        const alpha = Math.round(weight * 255)
        if (alpha <= result.mask[i]) continue
        result.mask[i] = alpha
        const xN = ((x + 0.5 - nx) * ux + (y + 0.5 - ny) * uy) / a
        const yN = ((x + 0.5 - nx) * tx + (y + 0.5 - ny) * ty) / b
        const tip = hasNose ? Math.exp(-16 * xN * xN - 11 * yN * yN) : 0
        const rx = 0.94 * qx + 3 * xN * tip,
          ry = 0.72 * qy + 2.1 * yN * tip
        result.dx[i] = ux * rx + tx * ry
        result.dy[i] = uy * rx + ty * ry
      }
  }
  return result
}
