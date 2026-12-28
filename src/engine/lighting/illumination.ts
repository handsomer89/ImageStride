import type { Rgb16 } from '../precision/surface.ts'
import type { Grid, Reader } from './surface.ts'

// Colour conversion is shared by the low-resolution illumination estimate
// and the full-resolution exposure pass.
export const toLinear = Float32Array.from({ length: 256 }, (_, i) => {
  const v = i / 255
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
})

export type Exposure = Grid & { luma: Float32Array; alpha: Float32Array }

// Integrate over actual source pixel footprints. In particular a saturated
// hidden RGB value underneath a fully transparent cutout cannot cast a shadow.
export function scene(input: ImageData | Rgb16, { width: w, height: h }: Grid, inverse?: Float32Array): Exposure {
  const linear = inverse ?? toLinear
  const channels = inverse ? 3 : 4
  const { width, height, data } = input
  const luma = new Float32Array(w * h),
    alpha = new Float32Array(w * h)
  for (let y = 0, i = 0; y < h; y++) {
    const y0 = y * height,
      y1 = y0 + height
    for (let x = 0; x < w; x++, i++) {
      const x0 = x * width,
        x1 = x0 + width
      let sum = 0,
        weight = 0
      for (let sy = Math.floor(y0 / h); sy * h < y1; sy++) {
        const fy = Math.min(y1, (sy + 1) * h) - Math.max(y0, sy * h)
        for (let sx = Math.floor(x0 / w); sx * w < x1; sx++) {
          const k = (sy * width + sx) * channels
          const coverage = (inverse ? 255 : data[k + 3]) * fy * (Math.min(x1, (sx + 1) * w) - Math.max(x0, sx * w))
          sum +=
            coverage *
            (0.2126 * linear[data[k]] + 0.7152 * linear[data[k + 1]] + 0.0722 * linear[data[k + 2]])
          weight += coverage
        }
      }
      luma[i] = weight > 0 ? sum / weight : 0
      alpha[i] = weight / (255 * width * height)
    }
  }
  return { width: w, height: h, luma, alpha }
}

// Box-integrated energy and support are calculated independently. Division
// excludes the other side of a selected foreground, even for hair and cutouts.
function integrate(
  w: number,
  h: number,
  field: Float32Array,
  weights: Float32Array,
  z?: Float32Array,
  strength = 0,
  upper = 1,
) {
  const stride = w + 1,
    size = stride * (h + 1)
  const energy = new Float64Array(size),
    mass = new Float64Array(size)
  const samples = z
    ? { sum: new Float64Array(size), square: new Float64Array(size), cross: new Float64Array(size) }
    : undefined
  const regularizer = (0.025 / Math.max(0.001, strength)) ** 2
  for (let y = 0, i = 0; y < h; y++) {
    let sum = 0,
      total = 0,
      sz = 0,
      szz = 0,
      szy = 0
    for (let x = 0; x < w; x++, i++) {
      const k = (y + 1) * stride + x + 1
      total += weights[i]
      sum += field[i] * weights[i]
      energy[k] = energy[k - stride] + sum
      mass[k] = mass[k - stride] + total
      if (z && samples) {
        const m = weights[i] * z[i]
        sz += m
        szz += m * z[i]
        szy += m * field[i]
        samples.sum[k] = samples.sum[k - stride] + sz
        samples.square[k] = samples.square[k - stride] + szz
        samples.cross[k] = samples.cross[k - stride] + szy
      }
    }
  }
  return (x: number, y: number, r: number) => {
    const left = Math.max(0, x - r),
      right = Math.min(w, x + r + 1)
    const top = Math.max(0, y - r) * stride,
      bottom = Math.min(h, y + r + 1) * stride
    const tl = top + left,
      tr = top + right,
      bl = bottom + left,
      br = bottom + right
    const covered = mass[br] + mass[tl] - mass[tr] - mass[bl]
    if (covered <= 1e-5) return 0
    const mean = (energy[br] + energy[tl] - energy[tr] - energy[bl]) / covered
    if (!z || !samples) return mean
    // Local linear regression against relative depth. A bright distant wall
    // must not be mistaken for missing illumination inside dark foreground hair.
    const { sum, square, cross } = samples
    const mz = (sum[br] + sum[tl] - sum[tr] - sum[bl]) / covered
    const variance = Math.max(0, (square[br] + square[tl] - square[tr] - square[bl]) / covered - mz * mz)
    const covariance = (cross[br] + cross[tl] - cross[tr] - cross[bl]) / covered - mz * mean
    return Math.min(upper, Math.max(0, mean + (covariance * (z[y * w + x] - mz)) / (variance + regularizer)))
  }
}

// Approximate the missing diffuse component from two low-frequency scales.
// Apply only positive compensation to the original pixels; the high-frequency
// component is never resampled or pasted back.
export function shadowRecovery(
  frame: Exposure,
  softness: number,
  read?: Reader,
  z?: Float32Array,
  strength = 0,
) {
  const { width: w, height: h, luma, alpha } = frame
  const selected = read ? alpha.slice() : alpha
  if (read) for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i++) selected[i] *= read(x, y)
  const mean = integrate(w, h, luma, selected, z, strength)
  const length = Math.max(w, h)
  const inner = Math.max(1, Math.round(0.006 * length))
  const outer = Math.max(inner + 1, Math.round((0.028 + 0.001 * softness) * length))
  const field = new Float32Array(w * h)
  for (let y = 0, i = 0; y < h; y++)
    for (let x = 0; x < w; x++, i++) {
      if (!selected[i]) continue
      const broad = mean(x, y, outer),
        local = mean(x, y, inner)
      // Retain strong luminance steps while averaging fine texture/noise.
      const small = Math.min(luma[i] * 1.25 + 0.006, Math.max(luma[i] * 0.78 - 0.006, local))
      if (broad < small + 0.001) continue
      // A small black point and bounded gain avoid over-amplifying dark noise.
      const stops = Math.log2((broad + 0.024) / (small + 0.024))
      field[i] = Math.min(1.68, stops) * Math.min(1, small / 0.022)
    }
  const blurred = integrate(w, h, field, selected, luma, 0.9, 1.68)
  for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i++) field[i] = blurred(x, y, inner)
  return field
}
