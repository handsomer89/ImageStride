import { read, write, type HealingImage } from './pixels.ts'
import type { HealingStroke } from './stroke.ts'
import { brushMask } from './mask.ts'
import { findHealingSource } from './search.ts'
import { boundaryField } from './field.ts'

export type Area = { x: number; y: number; w: number; h: number }
const snap = (n: number) => (Math.abs(n - Math.round(n)) < 1e-6 ? Math.round(n) : n)
export const nearest = (n: number) => Math.sign(n) * Math.floor(Math.abs(n) + 0.5 + 1e-8)

// Sample in premultiplied alpha. Never read hidden colours from a cutout.
function sample(image: HealingImage, x: number, y: number, out: Float32Array) {
  const { width, height } = image
  if (x <= -1 || y <= -1 || x >= width || y >= height) return 0
  const ix = Math.floor(x),
    iy = Math.floor(y)
  const a = (Math.max(0, iy) * width + Math.max(0, ix)) * 4,
    fx = x - ix,
    fy = y - iy
  if (!fx && !fy) {
    out[0] = read(image, a)
    out[1] = read(image, a + 1)
    out[2] = read(image, a + 2)
    return read(image, a + 3) / 255
  }
  // A fractional sample that straddles the canvas has partial coverage.
  // Outside taps carry zero alpha, without repeating or dropping a whole row.
  const b = ix >= 0 && ix + 1 < width ? a + 4 : a,
    off = iy >= 0 && iy + 1 < height ? width * 4 : 0
  const x0 = ix >= 0 ? 1 - fx : 0,
    x1 = ix + 1 < width ? fx : 0,
    y0 = iy >= 0 ? 1 - fy : 0,
    y1 = iy + 1 < height ? fy : 0
  const k1 = read(image, a + 3) * x0 * y0,
    k2 = read(image, b + 3) * x1 * y0
  const k3 = read(image, a + off + 3) * x0 * y1,
    k4 = read(image, b + off + 3) * x1 * y1
  const sum = k1 + k2 + k3 + k4
  if (!sum) return 0
  for (let c = 0; c < 3; c++)
    out[c] = (k1 * read(image, a + c) + k2 * read(image, b + c) + k3 * read(image, a + off + c) + k4 * read(image, b + off + c)) / sum
  return sum / 255
}

export function replayStroke(
  image: HealingImage, stroke: HealingStroke, mask = brushMask(image, stroke),
  guard?: (rgb: Float32Array) => void,
): Area | undefined {
  if (!stroke.opacity) return
  const { width, height } = image
  const source =
    stroke.source === undefined ? findHealingSource(image, stroke, undefined, mask) : stroke.source
  const anchor = stroke.points[0]
  // Integer translations for healing keep texture sharp. The stamp also
  // permits sub-pixel alignment, for example after a resolution change.
  const shift = stroke.mode === 'clone' ? snap : nearest
  const dx = source ? shift((source.x - anchor.x) * width) : 0
  const dy = source ? shift((source.y - anchor.y) * height) : 0
  if (source && !dx && !dy) return
  const field =
    stroke.mode === 'clone' ? undefined : boundaryField(image, mask, source ? { dx, dy } : undefined)
  if (!field && !source) return
  const sampleRGB = new Float32Array(3)
  const correction = new Float32Array(3)
  // A constant translation allows an overlap-safe traversal like memmove.
  // Every dab reads the image immediately BEFORE this stroke even if the
  // source and target overlap. Only the shared output needs a full-size copy.
  const sx = dx < 0 ? -1 : 1,
    sy = dy < 0 ? -1 : 1
  for (let y = sy > 0 ? 0 : mask.h - 1; y >= 0 && y < mask.h; y += sy) {
    for (let x = sx > 0 ? 0 : mask.w - 1; x >= 0 && x < mask.w; x += sx) {
      const ink = mask.ink[y * mask.w + x]
      if (!ink) continue
      const u = x + mask.x,
        v = y + mask.y,
        i = (v * width + u) * 4
      if (!read(image, i + 3)) continue
      const alpha = source ? sample(image, u + dx, v + dy, sampleRGB) : 1
      if (!alpha) continue
      guard?.(sampleRGB)
      if (field) field(x, y, correction)
      const t = (stroke.opacity * alpha * ink) / 255
      for (let c = 0; c < 3; c++) {
        const target = Math.max(0, Math.min(255, sampleRGB[c] + correction[c]))
        const at = i + c, current = read(image, at)
        write(image, at, current + (target - current) * t)
      }
    }
  }
  return { x: mask.x, y: mask.y, w: mask.w, h: mask.h }
}
