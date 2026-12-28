import type { Rgb16 } from '../precision/surface.ts'
import { unpack, sampleMap } from '../masks/raster.ts'
import type { Aperture, LensEdit } from './lens.ts'

const clamp = (n: number) => Math.max(0, Math.min(1, n))

// Each aperture row contributes a horizontal span. A difference array makes
// this linear in the blur radius rather than its square. Polygon rows are the
// intersections of the corresponding edge half-planes.
type Span = { y: number; left: number; right: number; l0: number; l1: number; r0: number; r1: number }
function footprint(radius: number, shape: Aperture): Span[] {
  const sides = shape === 'pentagon' ? 5 : shape === 'octagon' ? 8 : 0
  const edges = Array.from({ length: sides }, (_, i) => {
    const angle = (i + 0.5) * ((Math.PI * 2) / sides) - Math.PI / 2
    return { x: Math.cos(angle), y: Math.sin(angle) }
  })
  const rows: Span[] = []
  let area = 0
  // Integrate a horizontal strip with partial pixels at both edges. Split the
  // difference-array impulses across neighbouring cells instead of rounding
  // the circle of confusion to the nearest whole pixel.
  function span(y: number, a: number, b: number, energy: number) {
    if (a >= b) return
    const left = Math.floor(a + 0.5),
      right = Math.floor(b + 0.5)
    const dl = a + 0.5 - left,
      dr = b + 0.5 - right
    area += (b - a) * energy
    rows.push({
      y,
      left,
      right,
      l0: (1 - dl) * energy,
      l1: dl * energy,
      r0: (1 - dr) * energy,
      r1: dr * energy,
    })
  }
  // A five-sided aperture has a flat base. Clip its fractional row coverage
  // before evaluating each span so the base does not pop in as a whole row.
  const lower = sides === 5 ? radius * Math.cos(Math.PI / sides) : radius
  const last = Math.ceil(radius - 0.5)
  for (let y = -last; y <= last; y++) {
    const top = Math.max(y - 0.5, -radius),
      bottom = Math.min(y + 0.5, lower)
    if (bottom <= top) continue
    const vertical = bottom - top,
      mid = 0.5 * (top + bottom)
    if (sides) {
      let a = -radius,
        b = radius
      for (const edge of edges) {
        const n = radius * Math.cos(Math.PI / sides) - edge.y * mid
        if (edge.x < -0.0001) a = Math.max(a, n / edge.x)
        else if (edge.x > 0.0001) b = Math.min(b, n / edge.x)
        else if (n < 0) b = -2 * radius
      }
      span(y, a, b, vertical)
    } else {
      const width =
        shape === 'cat'
          ? (Math.sqrt((1 + 0.43 ** 2) * radius * radius - mid * mid) - 0.43 * radius) * 0.82
          : Math.sqrt(radius * radius - mid * mid)
      span(y, -width, width, vertical)
      if (shape === 'bubble') {
        const inner = radius * 0.78
        const t = Math.max(y - 0.5, -inner),
          b = Math.min(y + 0.5, inner)
        if (b > t) {
          const x = Math.min(width, Math.sqrt(inner * inner - ((t + b) / 2) ** 2))
          span(y, -x, x, -0.72 * (b - t))
        }
      }
    }
  }
  for (const row of rows) {
    row.l0 /= area
    row.l1 /= area
    row.r0 /= area
    row.r1 /= area
  }
  return rows
}

const focusTolerance = (range: number) => Math.max(0.005, range / 200)
function evaluate(lens: LensEdit, w: number, h: number) {
  const { depth, matte, paint, range, plane, foreground, background } = lens
  const read = sampleMap(unpack(depth), depth.w, depth.h, w, h)
  const subject = matte && lens.protect ? sampleMap(unpack(matte), matte.w, matte.h, w, h) : null
  const marks = paint ? sampleMap(unpack(paint), paint.w, paint.h, w, h) : null
  const tolerance = focusTolerance(range)
  return (x: number, y: number) => {
    const offset = read(x, y) / 255 - plane / 100
    const near = offset > 0
    const distance = Math.max(0, Math.abs(offset) - tolerance)
    const amount = clamp(distance * 2.3) * (near ? foreground : background) * 0.01
    const coverage = subject ? clamp(subject(x, y) / 255) : 0
    const brush = marks ? marks(x, y) - 128 : 0
    const blur = amount * (1 - coverage)
    const value = brush > 0 ? blur + ((1 - blur) * brush) / 127 : blur * (1 + brush / 128)
    return near ? value : -value
  }
}

const stops = [
  [85, 48, 142],
  [148, 80, 167],
  [212, 116, 133],
  [246, 179, 83],
  [255, 241, 161],
]
const ramp = Uint8ClampedArray.from({ length: 256 * 3 }, (_, i) => {
  const pos = (Math.floor(i / 3) * 4) / 255,
    band = Math.min(3, pos | 0),
    c = i % 3
  return stops[band][c] + (stops[band + 1][c] - stops[band][c]) * (pos - band)
})

// False colour is used only in the working view, never on export.
export function showFocus(input: ImageData, lens: LensEdit, depthOnly = false) {
  const { width: w, height: h, data } = input
  const out = new ImageData(w, h)
  const read = depthOnly
    ? sampleMap(unpack(lens.depth), lens.depth.w, lens.depth.h, w, h)
    : evaluate(lens, w, h)
  const plane = lens.plane / 100,
    tolerance = focusTolerance(lens.range)
  for (let y = 0, i = 0; y < h; y++)
    for (let x = 0; x < w; x++, i += 4) {
      if (!data[i + 3]) {
        out.data[i] = data[i]
        out.data[i + 1] = data[i + 1]
        out.data[i + 2] = data[i + 2]
        continue
      }
      const t = read(x, y)
      if (depthOnly) {
        const start = 3 * Math.round(t)
        const selected = Math.abs(t / 255 - plane) <= tolerance
        const weight = selected ? 0.53 : 0
        for (let k = 0; k < 3; k++) out.data[i + k] = ramp[start + k] * (1 - weight) + 255 * weight
      } else {
        const a = 0.67 * (1 - clamp(Math.abs(t) * 4))
        out.data[i] = data[i] + (255 - data[i]) * a
        out.data[i + 1] = data[i + 1] + (183 - data[i + 1]) * a
        out.data[i + 2] = data[i + 2] + (44 - data[i + 2]) * a
      }
      out.data[i + 3] = data[i + 3]
    }
  return out
}

type Accumulator = Float32Array | Float64Array
function impulse(layer: Accumulator, i: number, k: number, r: number, g: number, b: number, a: number) {
  layer[i] += r * k
  layer[i + 1] += g * k
  layer[i + 2] += b * k
  layer[i + 3] += a * k
}

export function blurLens(input: ImageData, lens: LensEdit) {
  return bokeh(input, lens) ?? input
}

export function blurLens16(input: Rgb16, lens: LensEdit) {
  bokeh(input, lens)
}

function bokeh(input: ImageData | Rgb16, lens: LensEdit) {
  if (!lens.enabled || !lens.strength) return
  const { width, height, data } = input
  const maxEdge = Math.max(width, height)
  const maxRadius = lens.strength * 0.00036 * maxEdge
  // The two accumulators are bounded, even on a full-resolution RAW. Allocate
  // only the planes that actually receive light.
  const scale = Math.min(1, 1080 / maxEdge)
  const w = Math.max(1, Math.round(width * scale)),
    h = Math.max(1, Math.round(height * scale))
  const stride = (w + 1) * 4
  const packed = data instanceof Uint16Array
  const channels = packed ? 3 : 4
  const unit = packed ? 257 : 1
  // Subtracting bright impulses next to deep shadows can lose dark codes
  // in a prefix sum. Use doubles only for these two bounded RGB16 grids.
  const Accumulate = packed ? Float64Array : Float32Array
  const layers: (Accumulator | undefined)[] = []
  const read = evaluate(lens, width, height)
  const apertures: Span[][] = []
  const high = Math.max(0, lens.highlights) * 0.01
  const sx = width / w,
    sy = height / h
  const bin = new Float64Array(10)
  for (let y = 0; y < h; y++) {
    const top = Math.round(y * sy),
      bottom = Math.round((y + 1) * sy)
    for (let x = 0; x < w; x++) {
      const left = Math.round(x * sx),
        right = Math.round((x + 1) * sx)
      // Classify before downsampling. A grid cell can straddle a sharp subject
      // boundary. Its protected pixels must never colour a background highlight.
      bin.fill(0)
      for (let py = top; py < bottom; py++) {
        for (let px = left, i = channels * (py * width + left); px < right; px++, i += channels) {
          if (!packed && !data[i + 3]) continue
          const value = read(px, py)
          const amount = Math.abs(value)
          if (amount < 0.001) continue
          const j = value > 0 ? 5 : 0
          const a = data[i] / unit,
            b = data[i + 1] / unit,
            c = data[i + 2] / unit
          const highlight = clamp((a * 0.28 + b * 0.62 + c * 0.1 - 172) / 83)
          const energy = (packed ? 1 : data[i + 3] / 255) * (1 + 10 * high * highlight * highlight) * clamp(amount * 6)
          bin[j] += a * a * energy
          bin[j + 1] += b * b * energy
          bin[j + 2] += c * c * energy
          bin[j + 3] += energy
          bin[j + 4] += amount * energy
        }
      }
      for (let j = 0; j <= 5; j += 5) {
        const sum = bin[j + 3]
        if (!sum) continue
        const r = Math.max(16, Math.round((bin[j + 4] / sum) * maxRadius * scale * 16))
        const spans = (apertures[r] ??= footprint(r / 16, lens.aperture))
        const layer = (layers[j ? 1 : 0] ??= new Accumulate(h * stride))
        const gain = 1 / ((right - left) * (bottom - top))
        const red = bin[j] * gain,
          green = bin[j + 1] * gain,
          blue = bin[j + 2] * gain,
          alpha = sum * gain
        const edge = lens.aperture === 'cat' ? ((x + 0.5) / w - 0.5) * 0.7 : 0
        for (const row of spans) {
          const py = y + row.y
          if (py < 0 || py >= h) continue
          const shift = edge * row.y
          const cx = x + Math.sign(shift) * Math.floor(Math.abs(shift) + 0.5)
          const start = cx + row.left,
            end = cx + row.right
          if (start >= w || end < 0) continue
          const base = py * stride
          const a = base + 4 * Math.max(0, start),
            b = base + 4 * Math.min(w, end)
          impulse(layer, a, row.l0, red, green, blue, alpha)
          impulse(layer, start < 0 ? a : a + 4, row.l1, red, green, blue, alpha)
          impulse(layer, b, -row.r0, red, green, blue, alpha)
          impulse(layer, end >= w ? b : b + 4, -row.r1, red, green, blue, alpha)
        }
      }
    }
  }
  if (!layers.length) return
  for (const layer of layers) {
    if (!layer) continue
    for (let y = 0; y < h; y++) {
      let r = 0,
        g = 0,
        b = 0,
        a = 0
      for (let x = 0, i = y * stride; x < w; x++, i += 4) {
        r += layer[i]
        g += layer[i + 1]
        b += layer[i + 2]
        a += layer[i + 3]
        layer[i] = r
        layer[i + 1] = g
        layer[i + 2] = b
        layer[i + 3] = a
      }
    }
  }
  const out = packed ? undefined : new ImageData(width, height)
  out?.data.set(data)
  const result = out?.data ?? data
  for (let y = 0, i = 0; y < height; y++) {
    const v = Math.max(0, Math.min(h - 1, (y + 0.5) / sy - 0.5)),
      row = Math.floor(v),
      dy = v - row
    const t = row * stride,
      b = Math.min(h - 1, row + 1) * stride
    for (let x = 0; x < width; x++, i += channels) {
      if (!packed && !data[i + 3]) continue
      const distance = read(x, y)
      if (!distance) continue
      const radius = Math.abs(distance) * maxRadius
      const blend = clamp(radius / (sx * 0.96)) * clamp(Math.abs(distance) * 6)
      const layer = layers[distance > 0 ? 1 : 0]
      if (!layer) continue
      const u = Math.max(0, Math.min(w - 1, (x + 0.5) / sx - 0.5)),
        col = Math.floor(u),
        dx = u - col
      const l = col * 4,
        rr = Math.min(w - 1, col + 1) * 4
      const a = (1 - dx) * (1 - dy),
        c = dx * (1 - dy),
        d = (1 - dx) * dy,
        e = dx * dy
      const norm = layer[t + l + 3] * a + layer[t + rr + 3] * c + layer[b + l + 3] * d + layer[b + rr + 3] * e
      if (norm < 0.002) continue
      for (let k = 0; k < 3; k++) {
        const channel =
          layer[t + l + k] * a + layer[t + rr + k] * c + layer[b + l + k] * d + layer[b + rr + k] * e
        const adjusted = Math.sqrt(Math.max(0, channel / norm))
        const value = data[i + k] + (adjusted * unit - data[i + k]) * blend
        result[i + k] = packed ? Math.round(Math.min(65535, value)) : value
      }
    }
  }
  return out
}
