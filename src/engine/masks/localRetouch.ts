import type { Rgb16 } from '../precision/surface.ts'
import { code, level } from '../precision/retouchSurface.ts'
import { sampleMap } from './raster.ts'
import type { RegionSettings } from './semantic.ts'

function ramp(n: number, min: number, max: number) {
  const t = Math.max(0, Math.min(1, (n - min) / (max - min)))
  return t * t * (3 - 2 * t)
}
const limit = (n: number, cap: number) => Math.max(-cap, Math.min(cap, n))
const luma = (r: number, g: number, b: number) => (77 * r + 150 * g + 29 * b) / 256
const headroom = (v: number, change: number) =>
  change > 0 ? (255 - v) / change : change < 0 ? -v / change : 1

// Streaming weighted summed-area table over just the selected columns.
// A row is fully sampled before it can be modified in place. For a radius R,
// the last 2R+2 prefix rows contain all the rectangles the current row needs.
// Uint32 accumulators may wrap; rectangle differences are exact modulo 2^32
// because even 61² samples × 15 weight × 255² luma² fit in one unsigned word.
function scan(image: ImageData | Rgb16, alpha: Uint8Array, w: number, h: number, radius: number) {
  let l = w,
    t = h,
    r = 0,
    b = 0
  for (let y = 0, i = 0; y < h; y++)
    for (let x = 0; x < w; x++, i++) {
      if (alpha[i] < 88) continue
      l = Math.min(l, x)
      t = Math.min(t, y)
      r = Math.max(r, x + 1)
      b = Math.max(b, y + 1)
    }
  if (r <= l || b <= t) return
  const { width, height, data } = image
  const packed = data instanceof Uint16Array
  const step = packed ? 3 : 4
  const channel = packed ? (i: number) => level(data[i]) : (i: number) => data[i]
  const left = Math.max(0, Math.floor(((l - 1) * width) / w))
  const top = Math.max(0, Math.floor(((t - 1) * height) / h))
  const right = Math.min(width, Math.ceil(((r + 1) * width) / w))
  const bottom = Math.min(height, Math.ceil(((b + 1) * height) / h))
  const sample = sampleMap(alpha, w, h, width, height)
  const columns = right - left,
    stride = (columns + 1) * 5,
    rows = 2 * radius + 2
  // Preserve fractional channels and avoid cancellation when subtracting
  // large prefix sums. The original byte path keeps its exact modulo sums.
  const tables = packed ? new Float64Array(stride * rows) : new Uint32Array(stride * rows)
  const mask = new Uint8Array(columns * (radius + 1))
  let next = 0
  function prepare(row: number) {
    const last = Math.min(row + radius, bottom - top - 1)
    for (; next <= last; next++) {
      const y = next + top
      const prior = (next % rows) * stride
      const base = ((next + 1) % rows) * stride
      let n = 0,
        red = 0,
        green = 0,
        blue = 0,
        square = 0
      for (
        let x = left, p = (y * width + left) * step, q = 5, k = (next % (radius + 1)) * columns;
        x < right;
        x++, p += step, k++, q += 5
      ) {
        const value = packed || data[p + 3] === 255 ? Math.round(255 * ramp(sample(x, y), 88, 226)) : 0
        mask[k] = value
        const factor = value >>> 4
        if (factor) {
          const r = channel(p), g = channel(p + 1), b = channel(p + 2)
          const light = luma(r, g, b)
          n += factor
          red += factor * r
          green += factor * g
          blue += factor * b
          square += factor * (packed ? light * light : Math.round(light * light))
        }
        const a = prior + q,
          c = base + q
        tables[c] = tables[a] + n
        tables[c + 1] = tables[a + 1] + red
        tables[c + 2] = tables[a + 2] + green
        tables[c + 3] = tables[a + 3] + blue
        tables[c + 4] = tables[a + 4] + square
      }
    }
    return (row % (radius + 1)) * columns
  }
  function sum(tl: number, tr: number, bl: number, br: number) {
    const value = tables[br] + tables[tl] - tables[tr] - tables[bl]
    return packed ? value : value >>> 0
  }
  const stats = { light: 0, red: 0, blue: 0, variance: 0, coverage: 0 }
  function read(x: number, y: number, rad: number) {
    const lo = Math.max(0, x - rad),
      hi = Math.min(columns, x + rad + 1)
    const first = Math.max(0, y - rad),
      end = Math.min(bottom - top, y + rad + 1)
    const above = (first % rows) * stride,
      below = (end % rows) * stride
    const tl = above + lo * 5,
      tr = above + hi * 5,
      bl = below + lo * 5,
      br = below + hi * 5
    const total = sum(tl, tr, bl, br)
    if (!total) return
    const red = sum(tl + 1, tr + 1, bl + 1, br + 1) / total
    const green = sum(tl + 2, tr + 2, bl + 2, br + 2) / total
    const blue = sum(tl + 3, tr + 3, bl + 3, br + 3) / total
    const light = luma(red, green, blue)
    stats.light = light
    stats.red = red
    stats.blue = blue
    stats.coverage = total / ((hi - lo) * (end - first) * 15)
    stats.variance = Math.max(0, sum(tl + 4, tr + 4, bl + 4, br + 4) / total - light * light)
    return stats
  }
  return { left, top, bottom, columns, mask, prepare, read }
}

// The caller supplies a fresh output canvas, never the original image.
// Weighting precedes every window sum, so even large radii cannot borrow
// colour from fingers outside the selected skin, a bright dress or the sky.
export function retouchRegion(
  image: ImageData | Rgb16,
  settings: RegionSettings,
  bits: 2 | 4,
  alpha: Uint8Array,
  w: number,
  h: number,
) {
  const { width, height, data } = image
  const packed = data instanceof Uint16Array
  const step = packed ? 3 : 4
  const channel = packed ? (i: number) => level(data[i]) : (i: number) => data[i]
  const hair = bits === 2
  const long = Math.max(width, height)
  const small = Math.max(1, Math.min(4, Math.round(long / 1550)))
  const medium = Math.max(3, Math.min(15, Math.round(long / 340)))
  const radius = Math.max(7, Math.min(30, Math.round(long / (hair ? 130 : 96))))
  const view = scan(image, alpha, w, h, radius)
  if (!view) return
  const { left, top, bottom, columns, mask, prepare, read } = view
  const opacity = settings.opacity / 100
  const texture = (settings.hairTexture ?? 0) / 100
  const gloss = (settings.hairGloss ?? 0) / 100
  const smooth = (settings.bodySmooth ?? 0) / 100
  const even = (settings.bodyEven ?? 0) / 100
  const bright = (settings.bodyBright ?? 0) / 100
  for (let y = 0; y < bottom - top; y++) {
    const line = prepare(y)
    for (let x = 0, p = ((top + y) * width + left) * step; x < columns; x++, p += step) {
      const amount = (mask[line + x] / 255) * opacity
      if (!amount) continue
      const near = read(x, y, small)
      if (!near) continue
      const r = channel(p),
        g = channel(p + 1),
        b = channel(p + 2)
      const light = luma(r, g, b)
      const high = light - near.light
      const nearMean = near.light
      const edge = ramp(near.coverage, 0.14, 0.65)
      if (!edge) continue
      const nearVariance = near.variance
      const far = read(x, y, radius)
      if (!far) continue
      const farMean = far.light
      let lift = 0,
        dr = 0,
        db = 0
      if (hair) {
        // Preserve deep black and clipped highlights. Gloss favours
        // existing illuminated locks; texture is a restrained high pass.
        const exposure = ramp(light, 4, 29) * (1 - ramp(light, 208, 253))
        const contrast = nearMean - farMean
        const strand = 0.66 * high + 0.34 * contrast
        const detail =
          limit(strand, 14) * ramp(Math.abs(strand), 0.7, 4.5) * (1 - ramp(Math.abs(high), 21, 48))
        const sheen = 1.5 + 4 * ramp(light, 22, 100) + 0.58 * Math.min(20, Math.max(0, contrast))
        lift =
          edge *
          exposure *
          (1 - ramp(nearVariance, 31 ** 2, 65 ** 2)) *
          (texture * 0.92 * detail + gloss * sheen)
      } else {
        // Smooth broad unevenness separately from the native fine residual.
        // A strong variation (e.g. a knuckle crease) attenuates the correction.
        const safe = edge * (1 - ramp(Math.abs(high), 7, 22)) * (1 - ramp(nearVariance, 15 ** 2, 34 ** 2))
        const support = ramp(far.coverage, 0.09, 0.44) * (1 - ramp(far.variance, 20 ** 2, 39 ** 2))
        if (even && safe) {
          const u = far.red - farMean - (r - light)
          const v = far.blue - farMean - (b - light)
          const strength = even * 0.88 * safe * support * (1 - ramp(Math.abs(u) + Math.abs(v), 20, 49))
          dr = limit(u, 23) * strength
          db = limit(v, 23) * strength
        }
        if (smooth && safe) {
          const mid = read(x, y, medium)
          if (mid) {
            const preserve = (1 - ramp(mid.variance, 14 ** 2, 29 ** 2)) * ramp(mid.coverage, 0.14, 0.65)
            const band = 0.6 * (mid.light - nearMean) + 0.23 * support * (farMean - nearMean) - 0.11 * high
            lift = smooth * safe * preserve * limit(band, 19)
          }
        }
        lift += (edge * bright * light * (255 - light)) / 495
      }
      let dg = -(77 * dr + 29 * db) / 150
      // Reduce all three chroma deltas together at the RGB gamut boundary.
      // Otherwise an almost clipped red channel darkens a lit fingertip.
      if (dr || db) {
        const scale = Math.min(1, headroom(r, dr), headroom(g, dg), headroom(b, db))
        dr *= scale
        dg *= scale
        db *= scale
      }
      const gain = Math.max(
        -Math.min(r + dr, g + dg, b + db),
        Math.min(255 - Math.max(r + dr, g + dg, b + db), lift),
      )
      if (packed) {
        data[p] = code(r + amount * (gain + dr))
        data[p + 1] = code(g + amount * (gain + dg))
        data[p + 2] = code(b + amount * (gain + db))
      } else {
        data[p] += amount * (gain + dr)
        data[p + 1] += amount * (gain + dg)
        data[p + 2] += amount * (gain + db)
      }
    }
  }
}
