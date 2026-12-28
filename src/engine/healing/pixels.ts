import type { Spot } from '../../core/model.ts'
import type { Rgb16 } from '../precision/surface.ts'

// Healing coordinates and colour differences retain their historical RGBA
// offsets and display units. RGB16 has implicit opaque alpha and fractional
// channels, so replay only needs the brush mask and its small edge field.
export type HealingImage = ImageData | Rgb16
export function read({ data }: HealingImage, index: number) {
  if (!(data instanceof Uint16Array)) return data[index]
  const c = index & 3
  return c === 3 ? 255 : data[3 * (index >>> 2) + c] / 257
}
export function write({ data }: HealingImage, index: number, value: number) {
  if (data instanceof Uint16Array) data[3 * (index >>> 2) + (index & 3)] = Math.round(value * 257)
  else data[index] = value
}

// Repair each spot by interpolating opposing edge samples. A soft feather
// gives a continuous boundary. Spots are replayed in their original order.
export function heal(data: HealingImage, spot: Spot) {
  const { width: w, height: h } = data
  const cx = Math.round(spot.x * w),
    cy = Math.round(spot.y * h),
    r = Math.max(2, Math.round(spot.r * w))
  const index = (x: number, y: number) =>
    4 * (Math.min(h - 1, Math.max(0, y)) * w + Math.min(w - 1, Math.max(0, x)))
  for (let y = Math.max(0, cy - r); y <= Math.min(h - 1, cy + r); y++) {
    for (let x = Math.max(0, cx - r); x <= Math.min(w - 1, cx + r); x++) {
      const dx = x - cx,
        dy = y - cy,
        dist = (dx * dx + dy * dy) / (r * r)
      if (dist >= 1) continue
      const ax = Math.ceil(Math.sqrt(r * r - dy * dy)),
        ay = Math.ceil(Math.sqrt(r * r - dx * dx))
      const X = 0.5 + dx / (2 * ax),
        Y = 0.5 + dy / (2 * ay),
        alpha = Math.min(1, (1 - dist) * 2)
      const l = index(cx - ax, y),
        right = index(cx + ax, y),
        t = index(x, cy - ay),
        b = index(x, cy + ay)
      const p = index(x, y)
      for (let k = 0; k < 3; k++) {
        const fill = ((1 - X) * read(data, l + k) + X * read(data, right + k) + (1 - Y) * read(data, t + k) + Y * read(data, b + k)) * 0.5
        const at = p + k, current = read(data, at)
        write(data, at, current + alpha * (fill - current))
      }
    }
  }
}
