import type { Rgb16 } from '../precision/surface.ts'
import { level } from '../precision/retouchSurface.ts'
import { fade } from './selection.ts'
import type { GarmentRange } from './settings.ts'

export const tileSize = 320
const largestRadius = 72
const gridLimit = (tileSize + 2 * largestRadius + 1) ** 2
function rangeAmount(range: GarmentRange | undefined, channel: (p: number) => number, p: number, y: number) {
  if (!range || range === 'all') return 1
  const r = channel(p),
    g = channel(p + 1),
    b = channel(p + 2)
  // A saturated red gown can have the same luminance as a black suit.
  // Crossfade by chroma first so a dark-only adjustment preserves the red.
  const color = fade(Math.max(r, g, b) - Math.min(r, g, b), 30, 72)
  if (range === 'color') return color
  return (1 - color) * (range === 'light' ? fade(y, 108, 182) : 1 - fade(y, 59, 142))
}

export function radii(longEdge: number) {
  const weave = Math.max(1, Math.min(4, Math.round(longEdge / 1800)))
  const small = Math.max(3, Math.min(18, Math.round(longEdge / 287)))
  const large = Math.max(8, Math.min(54, Math.round(longEdge / 81)))
  const stain = Math.max(14, Math.min(largestRadius, Math.round(longEdge / 49)))
  const dust = Math.max(1, Math.min(5, Math.round(longEdge / 980)))
  return { weave, small, large, stain, dust }
}

// Use summed-area tables only for one tile plus its filter halo. Even a 64 MP
// frame has at most 465² cells per table. Six-bit weights keep all first
// moments below 2^32; the second moment uses exact integer sums in doubles.
export function createField(
  input: ImageData | Rgb16,
  sample: (x: number, y: number) => number,
  range: GarmentRange | undefined,
  margin: number,
  stain: boolean,
) {
  if (margin < 0 || margin > largestRadius) throw Error('衣物处理范围超限')
  const { width, height, data } = input
  const packed = data instanceof Uint16Array
  const channels = packed ? 3 : 4
  const channel = packed ? (p: number) => level(data[p]) : (p: number) => data[p]
  const luma = packed
    ? (p: number) => Math.fround((77 * channel(p) + 150 * channel(p + 1) + 29 * channel(p + 2)) / 256)
    : (p: number) => (77 * data[p] + 150 * data[p + 1] + 29 * data[p + 2] + 128) >>> 8
  const rows = Math.min(height, tileSize + 2 * margin) + 1
  const columns = Math.min(width, tileSize + 2 * margin) + 1
  const length = rows * columns
  if (length > gridLimit) throw Error('衣物分块尺寸超限')
  const alpha = new Uint8Array(length)
  const count = new Uint32Array(margin ? length : 0)
  // Byte inputs keep the original integer path. Fractional samples
  // require floating-point moments even for an entirely opaque matte.
  const Moments = packed ? Float64Array : Uint32Array
  const sum = new Moments(margin ? length : 0)
  const square = new Float64Array(margin ? length : 0)
  const red = stain && margin ? new Moments(length) : undefined
  const blue = stain && margin ? new Moments(length) : undefined
  let left = 0,
    top = 0,
    w = 0,
    h = 0,
    stride = 0
  function fill(x0: number, y0: number, x1: number, y1: number) {
    left = Math.max(0, x0 - margin)
    top = Math.max(0, y0 - margin)
    w = Math.min(width, x1 + margin) - left
    h = Math.min(height, y1 + margin) - top
    stride = w + 1
    if ((h + 1) * stride > length) throw Error('衣物分块范围超限')
    // A selection overlay or a tone-only change has no spatial filter.
    // Do not build or reserve the moment tables while brushing.
    if (!margin) {
      let covered = false
      for (let v = 0; v < h; v++) {
        const y = v + top
        for (let u = 0, j = (v + 1) * stride + 1, p = (y * width + left) * channels; u < w; u++, j++, p += channels) {
          const value = sample(u + left, y)
          const mask =
            value && (packed || data[p + 3] === 255)
              ? Math.round(255 * value * rangeAmount(range, channel, p, luma(p)))
              : 0
          alpha[j] = mask
          if (mask) covered = true
        }
      }
      return covered
    }
    count.fill(0, 0, stride)
    sum.fill(0, 0, stride)
    square.fill(0, 0, stride)
    if (red && blue) {
      red.fill(0, 0, stride)
      blue.fill(0, 0, stride)
    }
    let covered = false
    for (let v = 0; v < h; v++) {
      const y = v + top
      let n = 0,
        s = 0,
        sq = 0,
        r = 0,
        b = 0
      let j = (v + 1) * stride + 1,
        p = (y * width + left) * channels
      count[j - 1] = sum[j - 1] = square[j - 1] = 0
      if (red && blue) red[j - 1] = blue[j - 1] = 0
      for (let u = 0; u < w; u++, j++, p += channels) {
        const x = u + left
        const value = sample(x, y)
        const light = luma(p)
        const mask =
          value && (packed || data[p + 3] === 255) ? Math.round(255 * value * rangeAmount(range, channel, p, light)) : 0
        alpha[j] = mask
        const k = mask >>> 2
        if (k) {
          covered = true
          n += k
          s += k * light
          sq += k * light * light
          if (red && blue) {
            r += k * channel(p)
            b += k * channel(p + 2)
          }
        }
        count[j] = count[j - stride] + n
        sum[j] = sum[j - stride] + s
        square[j] = square[j - stride] + sq
        if (red && blue) {
          red[j] = red[j - stride] + r
          blue[j] = blue[j - stride] + b
        }
      }
    }
    return covered
  }

  // The caller consumes a value before the next sample so the pixel loop
  // never allocates temporary arrays or boxes. Boundaries are clipped in
  // frame space, never at a block seam.
  const stats = { mean: 0, variance: 0, support: 0, red: 0, blue: 0 }
  function measure(x: number, y: number, radius: number, colour = false) {
    const l = Math.max(0, x - left - radius),
      t = Math.max(0, y - top - radius)
    const r = Math.min(w, x - left + radius + 1),
      b = Math.min(h, y - top + radius + 1)
    const tl = t * stride + l,
      tr = t * stride + r,
      bl = b * stride + l,
      br = b * stride + r
    const total = count[tl] + count[br] - count[tr] - count[bl]
    if (!total) {
      stats.support = stats.variance = stats.red = stats.blue = 0
      stats.mean = luma((y * width + x) * channels)
      return stats
    }
    const mean = (sum[tl] + sum[br] - sum[tr] - sum[bl]) / total
    const moment = (square[tl] + square[br] - square[tr] - square[bl]) / total
    stats.mean = mean
    stats.variance = Math.max(0, moment - mean * mean)
    stats.support = total / ((r - l) * (b - t) * 63)
    if (colour && red && blue) {
      stats.red = (red[tl] + red[br] - red[tr] - red[bl]) / total
      stats.blue = (blue[tl] + blue[br] - blue[tr] - blue[bl]) / total
    }
    return stats
  }
  function index(x: number, y: number) {
    return (y - top + 1) * stride + (x - left + 1)
  }
  function weight(x: number, y: number) {
    return alpha[index(x, y)] / 255
  }

  // Sparse fibres and dust stand apart from nearby fabric in several
  // directions. Require a similar pair on opposite sides so a boundary
  // between two different fabrics cannot supply a replacement colour.
  const fix = { r: 0, g: 0, b: 0, amount: 0 }
  function defect(x: number, y: number, radius: number, dust: number, lint: number) {
    fix.amount = 0
    if (x < radius || y < radius || x + radius >= width || y + radius >= height) return fix
    const j = index(x, y),
      p = (y * width + x) * channels,
      center = luma(p)
    let pos = 0,
      neg = 0,
      along = 0,
      r = 0,
      g = 0,
      b = 0,
      peak = 0
    for (let dir = 0; dir < 4; dir++) {
      const dx = dir === 0 ? 0 : radius
      const dy = dir === 1 ? 0 : dir === 3 ? -radius : radius
      const a = dy * stride + dx
      if (alpha[j - a] < 122 || alpha[j + a] < 122) continue
      const step = (dy * width + dx) * channels
      const i = p - step,
        k = p + step
      const first = luma(i),
        last = luma(k)
      const delta = (first + last) * 0.5 - center
      if (Math.max(Math.abs(first - center), Math.abs(last - center)) < 10) along++
      if (Math.abs(first - last) > 15 || Math.abs(delta) < 11) continue
      if (
        Math.abs(channel(i) - channel(k)) > 28 ||
        Math.abs(channel(i + 1) - channel(k + 1)) > 28 ||
        Math.abs(channel(i + 2) - channel(k + 2)) > 28
      )
        continue
      if (delta > 0) pos++
      else neg++
      r += channel(i) + channel(k)
      g += channel(i + 1) + channel(k + 1)
      b += channel(i + 2) + channel(k + 2)
      peak = Math.max(peak, Math.abs(delta))
    }
    if ((pos && neg) || pos + neg < 3) return fix
    const n = pos + neg
    const intensity = n === 4 ? dust : along ? lint : 0
    if (!intensity) return fix
    fix.amount = intensity * fade(peak, 11, 26) * (1 - fade(peak, 87, 168))
    fix.r = r / (2 * n)
    fix.g = g / (2 * n)
    fix.b = b / (2 * n)
    return fix
  }
  return { fill, measure, weight, defect }
}
