import { sampleMap, unpack } from '../masks/raster.ts'
import { regionWeights } from '../masks/semantic.ts'
import type { Landmarks, Point } from '../portrait/types.ts'
import type { GarmentEdit } from './settings.ts'

export function fade(x: number, min: number, max: number) {
  if (x <= min) return 0
  if (x >= max) return 1
  const t = (x - min) / (max - min)
  return t * t * (3 - 2 * t)
}

// A second, independent face guard catches misclassified makeup, bright
// highlights and white bridal accessories in front of a face. Use an
// expanded face oval, including the eyes, instead of a skin-colour test.
const oval = [10, 338, 297, 284, 389, 454, 361, 397, 379, 400, 152, 176, 150, 172, 132, 234, 162, 54, 67, 109]
function guardFace(mask: Uint8Array, w: number, h: number, face: Point[]) {
  const points = oval.map((i) => face[i]).filter((p) => p && Number.isFinite(p.x) && Number.isFinite(p.y))
  if (points.length < 4) return
  const cx = points.reduce((sum, p) => sum + p.x, 0) / points.length
  const cy = points.reduce((sum, p) => sum + p.y, 0) / points.length
  const ring = points.map((p) => ({ x: (cx + (p.x - cx) * 1.08) * w, y: (cy + (p.y - cy) * 1.08) * h }))
  const lo = Math.max(0, Math.floor(Math.min(...ring.map((p) => p.y))))
  const hi = Math.min(h, Math.ceil(Math.max(...ring.map((p) => p.y))))
  for (let y = lo; y < hi; y++) {
    const row = y + 0.5
    let left = w,
      right = 0,
      a = ring[ring.length - 1]
    for (const b of ring) {
      if (a.y > row !== b.y > row) {
        const x = a.x + ((row - a.y) * (b.x - a.x)) / (b.y - a.y)
        left = Math.min(left, x)
        right = Math.max(right, x)
      }
      a = b
    }
    if (right <= left) continue
    const start = Math.max(0, Math.floor(left) - 1),
      end = Math.min(w, Math.ceil(right) + 1)
    if (end <= start) continue
    for (let v = Math.max(0, y - 1); v <= Math.min(h - 1, y + 1); v++)
      mask.fill(0, v * w + start, v * w + end)
  }
}

export function garmentWeights(edit: GarmentEdit, landmarks?: Landmarks) {
  const { map, custom } = edit,
    { w, h } = map
  if (map.planes !== 2 || (custom && (custom.planes !== 1 || custom.w !== w || custom.h !== h)))
    throw Error('衣物选区尺寸不符')
  const alpha = custom ? unpack(custom).slice() : regionWeights(map, 16)
  if (!edit.manual) {
    const skinHair = regionWeights(map, 14)
    for (let i = 0; i < alpha.length; i++) {
      const protection = 1 - fade(skinHair[i], 30, 107)
      // An explicit add stroke may correct a missed sleeve or lace, but may
      // never override a confident face, bare arm, fingers or hair.
      if (protection <= 0 || alpha[i] < 122) alpha[i] = 0
      else alpha[i] = Math.round(alpha[i] * protection)
    }
  }
  if (landmarks) for (const face of landmarks.faces) guardFace(alpha, w, h, face)
  return alpha
}

export function hasGarmentArea(edit: GarmentEdit, landmarks?: Landmarks) {
  return garmentWeights(edit, landmarks).some((v) => v >= 128)
}

// Map a template to this photo, never to coordinates saved in the preset.
// Limit processing to the active bounding box. An integral over occupied
// cells lets the native-resolution filter also skip empty interior tiles.
export function garmentSelection(edit: GarmentEdit, width: number, height: number, landmarks?: Landmarks) {
  const { w, h } = edit.map
  const bytes = garmentWeights(edit, landmarks)
  const stride = w + 1
  const occupancy = new Uint32Array((h + 1) * stride)
  let x0 = w,
    y0 = h,
    x1 = 0,
    y1 = 0
  for (let y = 0, i = 0; y < h; y++) {
    let line = 0
    for (let x = 0; x < w; x++, i++) {
      if (bytes[i]) {
        x0 = Math.min(x0, x)
        x1 = Math.max(x1, x + 1)
        y0 = Math.min(y0, y)
        y1 = Math.max(y1, y + 1)
        line++
      }
      const cell = (y + 1) * stride + x + 1
      occupancy[cell] = occupancy[cell - stride] + line
    }
  }
  if (x1 <= x0 || y1 <= y0) return
  const at = sampleMap(bytes, w, h, width, height)
  return {
    left: Math.max(0, Math.floor(((x0 - 1) * width) / w)),
    top: Math.max(0, Math.floor(((y0 - 1) * height) / h)),
    right: Math.min(width, Math.ceil(((x1 + 1) * width) / w)),
    bottom: Math.min(height, Math.ceil(((y1 + 1) * height) / h)),
    intersects(left: number, top: number, right: number, bottom: number) {
      const l = Math.max(0, Math.floor((left * w) / width) - 1)
      const r = Math.min(w, Math.ceil((right * w) / width) + 1)
      const t = Math.max(0, Math.floor((top * h) / height) - 1) * stride
      const b = Math.min(h, Math.ceil((bottom * h) / height) + 1) * stride
      return occupancy[b + r] + occupancy[t + l] > occupancy[t + r] + occupancy[b + l]
    },
    // Apply the same confidence rule before and after the first brush stroke.
    // Otherwise touching a single cuff changes every seam in the photograph.
    weight: (x: number, y: number) => fade(at(x, y), 123, 238),
  }
}
