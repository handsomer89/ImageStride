import type { Face } from '../faces'
import { softCoordinate, softResponse } from '../imaging.ts'
import { profileSampler, type LightProfile } from './protection.ts'

export type Meter = {
  low: number
  middle: number
  high: number
  bright: number
  white?: { rb: number; mg: number; confidence: number }
  skin?: { middle: number; confidence: number; face: boolean }
  color?: number
  grid?: Uint8Array
  profile?: LightProfile
}

export const bound = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value))
const unit = (value: number) => bound(value, 0, 1)

// Match the editor's linear-light exposure and RGB white balance gains.
export function linear(value: number) {
  const x = value / 255
  return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4
}

const logs = Float64Array.from({ length: 256 }, (_, i) => Math.log2(linear(Math.max(1, i))))

// A tiny grid provides a second estimate for bursts or matching edits of a
// virtual copy. Invalid, transparent and clipped samples keep all-zero RGB.
function grid(frame: ImageData) {
  const { width, height, data } = frame
  if (width < 24 || height < 16) return
  const result = new Uint8Array(24 * 16 * 3)
  for (let y = 0; y < 16; y++)
    for (let x = 0; x < 24; x++) {
      const px = Math.floor(((x + 0.5) * width) / 24)
      const py = Math.floor(((y + 0.5) * height) / 16)
      const i = 4 * (py * width + px)
      const r = data[i],
        g = data[i + 1],
        b = data[i + 2]
      if (data[i + 3] < 200 || Math.min(r, g, b) < 18 || Math.max(r, g, b) > 248) continue
      const slot = 3 * (y * 24 + x)
      result[slot] = r
      result[slot + 1] = g
      result[slot + 2] = b
    }
  return result
}

type PairGain = { exposure: number; rb: number; mg: number; weight: number; uniform: boolean }
function matchingGain(a: Uint8Array, b: Uint8Array): PairGain | undefined {
  const pairs: number[][] = []
  for (let i = 0; i < a.length; i += 3) {
    if (!a[i] || !b[i]) continue
    pairs.push([logs[a[i]] - logs[b[i]], logs[a[i + 1]] - logs[b[i + 1]], logs[a[i + 2]] - logs[b[i + 2]]])
  }
  if (pairs.length < 48) return
  const median = (index: number) => pairs.map((p) => p[index]).sort((a, b) => a - b)[pairs.length >> 1]
  const dr = median(0),
    dg = median(1),
    db = median(2)
  let coherent = 0,
    tight = 0
  for (const [r, g, b] of pairs) {
    const error = Math.max(Math.abs(r - dr), Math.abs(g - dg), Math.abs(b - db))
    if (error < 0.11) coherent++
    if (error < 0.035) tight++
  }
  const weight = unit((coherent / pairs.length - 0.52) / 0.34)
  if (!weight) return
  const rb = dr - db,
    mg = (dr + db) / 2 - dg
  const tint = (mg + (0.001 * rb) / 0.014) / 0.007
  if (Math.abs(rb) > 0.85 || Math.abs(mg) > 0.6) return
  return { exposure: dg + 0.004 * tint, rb, mg, weight, uniform: tight / pairs.length > 0.87 }
}

const pairs = new WeakMap<Meter, WeakMap<Meter, PairGain | undefined>>()
export function burst(reference: Meter, source: Meter) {
  if (!reference.grid || !source.grid) return
  let store = pairs.get(reference)
  if (!store) {
    store = new WeakMap()
    pairs.set(reference, store)
  }
  if (!store.has(source)) store.set(source, matchingGain(reference.grid, source.grid))
  return store.get(source)
}

// A soft exposure alone preserves order but changes contrast. Accept this
// model only if a single shift predicts all three channels of almost every
// matched sample within the 8-bit rounding tolerance.
export function softShift(reference: Meter, source: Meter) {
  const a = reference.grid,
    b = source.grid
  if (!a || !b) return
  const changes: number[] = []
  for (let i = 0; i < a.length; i += 3)
    if (a[i] && b[i]) changes.push(softCoordinate(a[i + 1]) - softCoordinate(b[i + 1]))
  if (changes.length < 48) return
  const delta = changes.sort((x, y) => x - y)[changes.length >> 1]
  const response = softResponse(delta)
  let matched = 0
  for (let i = 0; i < a.length; i += 3) {
    if (!a[i] || !b[i]) continue
    if (
      Math.abs(a[i] - response(b[i])) <= 2 &&
      Math.abs(a[i + 1] - response(b[i + 1])) <= 2 &&
      Math.abs(a[i + 2] - response(b[i + 2])) <= 2
    )
      matched++
  }
  if (matched > changes.length * 0.9) return delta
}

function percentile(hist: Float64Array, q: number) {
  const weight = hist.reduce((a, b) => a + b, 0)
  let left = weight * q
  for (let i = 0; i < hist.length; i++) {
    left -= hist[i]
    if (left <= 0) return i
  }
  return hist.length - 1
}

// Skin is a weak constraint unless reliable face geometry is available.
// Warm scenery alone must never cause an aggressive white balance shift.
function warmSkin(r: number, g: number, b: number) {
  return unit((r - g + 1) / 14) * unit((g - b + 11) / 16) * unit((115 - r + b) / 40) * unit((66 - r + g) / 19)
}

function hasFace(faces: Face[], x: number, y: number, aspect: number) {
  return faces.some(
    (f) => ((x - f.x) / (0.34 * f.size)) ** 2 + ((y - f.y) / (0.4 * aspect * f.size)) ** 2 <= 1,
  )
}

// Faces are already transformed into the visible crop. Sample bounded
// statistics on a roughly uniform grid, even for very large images.
export function meter(frame: ImageData, faces: Face[] = []): Meter {
  const { width: w, height: h, data } = frame
  if (!Number.isSafeInteger(w) || !Number.isSafeInteger(h) || w * h * 4 !== data.length || w <= 0 || h <= 0)
    throw Error('预览像素无效')
  const pixels = w * h
  const step = Math.max(1, Math.ceil(Math.sqrt(pixels / 80000)))
  const row = Math.min(h - 1, step >> 1)
  const col = Math.min(w - 1, step >> 1)
  const visible = faces.filter((f) => Number.isFinite(f.x + f.y + f.size) && f.size > 0).slice(0, 16)
  const gray = new Float64Array(256)
  const bright = new Float64Array(256)
  const skin = new Float64Array(256)
  const cheeks = new Float64Array(256)
  const rb = new Float64Array(513)
  const mg = new Float64Array(513)
  const color = new Float64Array(256)
  const protect = profileSampler(frame)
  let usable = 0,
    neutral = 0,
    complexion = 0,
    cheek = 0,
    chromatic = 0,
    count = 0
  for (let y = row; y < h; y += step) {
    const ny = (y + 0.5) / h
    for (let x = col; x < w; x += step) {
      const i = 4 * (y * w + x)
      if (data[i + 3] < 128) continue
      const nx = (x + 0.5) / w
      const r = data[i],
        g = data[i + 1],
        b = data[i + 2]
      const v = Math.round(r * 0.299 + g * 0.587 + b * 0.114)
      const lo = Math.min(r, g, b),
        hi = Math.max(r, g, b),
        range = hi - lo
      protect.sample(x, y, i, v, lo, hi)
      // The peak distribution limits positive gains. A saturated backdrop
      // is not the same as a white dress or a bright cloud.
      bright[hi] += 1 - 0.95 * unit((range - 60) / 115)
      count++
      if (v < 7 || v > 248) continue
      const center = 1.1 - 1.15 * ((nx - 0.5) ** 2 + (ny - 0.5) ** 2)
      const fraction = range / (hi + lo + 32)
      const weight = center * (data[i + 3] / 255) * (1 - 0.83 * unit((fraction - 0.35) / 0.38))
      gray[v] += weight
      usable += weight
      const face = visible.length && hasFace(visible, nx, ny, w / h)
      const warm = warmSkin(r, g, b)
      // A flash may clip red on a face while green and blue still carry
      // useful luminance. Exclude it from white balance but keep the anchor.
      if (face && v >= 20 && v <= 242 && fraction < 0.49) {
        const faceWeight = weight * (0.18 + 0.82 * warm)
        cheeks[v] += faceWeight
        cheek += faceWeight
      }
      if (v < 25 || v > 235 || hi > 251 || lo < 8) continue
      const likely = weight * warm
      skin[v] += likely
      complexion += likely
      if (fraction < 0.65) {
        color[Math.round(255 * fraction)] += weight
        chromatic += weight
      }
      if (face) continue
      // White balance uses log ratios in the midtones. Smooth chroma
      // weighting favours near-neutral samples over a coloured backdrop.
      const confidence = unit((0.2 - fraction) / 0.135) ** 2 * (1 - 0.95 * warm) * weight
      if (!confidence) continue
      protect.neutral(logs[r] - logs[b], (logs[r] + logs[b]) * 0.5 - logs[g], confidence)
      rb[bound(Math.round((logs[r] - logs[b]) * 128) + 256, 0, 512)] += confidence
      mg[bound(Math.round(((logs[r] + logs[b]) * 0.5 - logs[g]) * 128) + 256, 0, 512)] += confidence
      neutral += confidence
    }
  }
  if (usable < 24 || usable < count * 0.035) throw Error('缺少可用的明暗层次')
  const result: Meter = {
    low: percentile(gray, 0.17),
    middle: percentile(gray, 0.5),
    high: percentile(gray, 0.83),
    bright: percentile(bright, 0.93),
    grid: grid(frame),
    profile: protect.finish(),
  }
  if (neutral >= Math.max(24, usable * 0.016)) {
    result.white = {
      rb: (percentile(rb, 0.5) - 256) / 128,
      mg: (percentile(mg, 0.5) - 256) / 128,
      confidence: Math.min(1, neutral / (0.1 * usable)),
    }
  }
  const trueFace = cheek >= 18
  if (trueFace || complexion >= Math.max(40, usable * 0.06)) {
    result.skin = {
      middle: percentile(trueFace ? cheeks : skin, 0.5),
      confidence: trueFace ? 1 : 0.4 * Math.min(1, complexion / (0.17 * usable)),
      face: trueFace,
    }
  }
  if (chromatic >= Math.max(24, usable * 0.17)) result.color = percentile(color, 0.67)
  return result
}
