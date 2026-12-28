import { precisionAmount, type PortraitData, type PortraitImage } from '../pixels.ts'
import type { Skin, SkinColourKey } from '../types.ts'
import { SKIN, clamp, dodge, edgeWeight, fade, luma, type Area } from './area.ts'
import { blur, expandRow } from './grid.ts'

export const colourCorrections = [
  ['自然匀色', { skinBalance: 42, skinRedness: 12, skinYellow: 9, skinLift: 12 }],
  ['红光修正', { skinBalance: 36, skinRedness: 38, skinYellow: 16, skinLift: 23 }],
  ['暖灯修正', { skinBalance: 30, skinRedness: 15, skinYellow: 40, skinLift: 20 }],
] as const satisfies readonly (readonly [string, Record<SkinColourKey, number>])[]

// The two colour axes are R-G and G-B. A local estimate is only used to
// steer colour, never to replace the original luminance or texture.
function plausible(y: number, a: number, b: number) {
  return y > 25 && y < 245 && a > -19 && b > -29 && a < 113 && b < 107 && a + b < 153
}
const limit = (v: number, max: number) => Math.max(-max, Math.min(max, v))

function quantile(bins: Uint32Array, rank: number) {
  for (let i = 0; i < bins.length; i++) {
    rank -= bins[i]
    if (rank <= 0) return i
  }
  return bins.length - 1
}

// One set of robust references per face. Give each sample one vote,
// independent of resolution. Hair, lips and isolated hot/cold pixels
// should not be the reference for an entire face.
function guideFor(input: PortraitImage, area: Area) {
  const { data: src, width } = input
  const step = Math.ceil(Math.max(area.w, area.h) / 384)
  const w = Math.ceil(area.w / step),
    h = Math.ceil(area.h / step)
  const grid = new Float32Array(4 * w * h)
  for (let y = 0; y < area.h; y++) {
    const row = Math.floor(y / step) * w
    let i = ((y + area.top) * width + area.left) * 4
    for (let x = 0, k = y * area.w; x < area.w; x++, k++, i += 4) {
      if (area.mask[k] !== SKIN || src[i + 3] !== 255) continue
      const r = src[i],
        g = src[i + 1],
        b = src[i + 2]
      const Y = luma(r, g, b),
        a = r - g,
        t = g - b
      if (!plausible(Y, a, t)) continue
      const j = 4 * (row + Math.floor(x / step))
      grid[j] += Y
      grid[j + 1] += a
      grid[j + 2] += t
      grid[j + 3]++
    }
  }
  const radius = Math.max(1, Math.round((area.size / step) * 0.014))
  blur(grid, new Float32Array(grid.length), w, h, radius)
  const light = new Uint32Array(256),
    red = new Uint32Array(256),
    yellow = new Uint32Array(256)
  let n = 0
  for (let i = 0; i < grid.length; i += 4) {
    const weight = grid[i + 3] / (step * step)
    if (weight <= 0.36) {
      grid[i] = grid[i + 1] = grid[i + 2] = grid[i + 3] = 0
      continue
    }
    const mass = grid[i + 3]
    const Y = grid[i] / mass
    const a = grid[i + 1] / mass
    const b = grid[i + 2] / mass
    // Interpolate premultiplied channels. A grid cell covering just a
    // sliver of the mouth must not shift or blacken a neighbouring cheek.
    const coverage = fade((weight - 0.36) / 0.46)
    grid[i] = coverage * Y
    grid[i + 1] = coverage * a
    grid[i + 2] = coverage * b
    grid[i + 3] = coverage
    if (weight < 0.68 || Y < 42 || Y > 225 || a < 0 || b < -12 || a + b < 10 || a > 108 || b > 98) continue
    n++
    light[Math.round(Y)]++
    red[Math.round(a)]++
    yellow[Math.round(b) + 32]++
  }
  if (n < Math.max(20, w * h * 0.025)) return
  return {
    grid,
    w,
    h,
    step,
    mid: quantile(light, n * 0.5),
    upper: quantile(light, n * 0.72),
    red: quantile(red, n * 0.5),
    yellow: quantile(yellow, n * 0.5) - 32,
  }
}

// Scale the whole chroma displacement if a component would clip. Round
// green last, using the actual red/blue changes, to keep |delta Y| < 0.3.
function tint(out: PortraitData, i: number, a: number, b: number) {
  const dg = -0.299 * a + 0.114 * b
  const dr = dg + a,
    db = dg - b
  let scale = 1
  if (dr > 255 - out[i]) scale = (255 - out[i]) / dr
  else if (dr < -out[i]) scale = -out[i] / dr
  if (dg > 255 - out[i + 1]) scale = Math.min(scale, (255 - out[i + 1]) / dg)
  else if (dg < -out[i + 1]) scale = Math.min(scale, -out[i + 1] / dg)
  if (db > 255 - out[i + 2]) scale = Math.min(scale, (255 - out[i + 2]) / db)
  else if (db < -out[i + 2]) scale = Math.min(scale, -out[i + 2] / db)
  const red = precisionAmount(out, dr * scale),
    blue = precisionAmount(out, db * scale)
  out[i] += red
  out[i + 1] -= precisionAmount(out, (red * 0.299 + blue * 0.114) / 0.587)
  out[i + 2] += blue
}

export function correctColour(input: PortraitImage, area: Area, params: Partial<Skin>) {
  const even = clamp((params.skinBalance || 0) / 100)
  const red = clamp((params.skinRedness || 0) / 100)
  const yellow = clamp((params.skinYellow || 0) / 100)
  const lift = clamp((params.skinLift || 0) / 100)
  if (!(even || red || yellow || lift) || area.size < 28) return
  const guide = guideFor(input, area)
  if (!guide) return
  const { grid, w, h, step, mid, upper } = guide
  const { data: out, width } = input
  const radius = Math.max(2, Math.min(48, Math.round(0.035 * area.size)))
  const row = step === 1 ? grid : new Float32Array(4 * area.w)
  for (let y = 0; y < area.h; y++) {
    if (step > 1) expandRow(grid, row, w, h, y, step)
    let i = 4 * ((area.top + y) * width + area.left)
    let j = step === 1 ? 4 * y * area.w : 0
    for (let x = 0, k = y * area.w; x < area.w; x++, k++, i += 4, j += 4) {
      if (area.mask[k] !== SKIN || out[i + 3] !== 255 || row[j + 3] <= 0) continue
      const r = out[i],
        g = out[i + 1],
        b = out[i + 2]
      const raw = luma(r, g, b),
        u = r - g,
        v = g - b
      if (!plausible(raw, u, v)) continue
      const coverage = row[j + 3]
      const Y = row[j] / coverage,
        a = row[j + 1] / coverage,
        t = row[j + 2] / coverage
      // Recheck at native resolution, including on downsampled guides.
      // Protect the darkest marks, hair, strongly coloured occlusions and
      // existing highlights. Never use the neighbouring face as fill.
      const edge = Math.max(Math.abs(raw - Y), 0.73 * Math.abs(u - a), 0.73 * Math.abs(v - t))
      const safe =
        coverage *
        fade((41 - edge) / 23) *
        fade((raw - mid * 0.43) / Math.max(20, mid * 0.19)) *
        fade((238 - raw) / 33) *
        fade((a + 9) / 16) *
        fade((t + 20) / 16) *
        fade((a + t - 1) / 18) *
        fade((113 - u) / 14) *
        fade((107 - v) / 15) *
        edgeWeight(area, x, y, k, SKIN, radius)
      if (!safe) continue
      if (even || red || yellow) {
        // Scale the reference gently across broad lighting gradients. The
        // low-frequency correction and fine chroma noise are independent.
        const tone = 1 + limit((Y - mid) / (mid + 65), 0.26)
        const meanA = guide.red * tone,
          meanB = guide.yellow * tone
        const da = even * limit((meanA - a) * 0.76, 17)
        const db = even * limit((meanB - t) * 0.76, 17)
        const adjustedA = a + da,
          adjustedB = t + db
        // Attenuate excess on one axis without erasing both warm axes.
        // Uniformly warm illumination can bias the whole face's median.
        const excessA = Math.max(0, adjustedA - meanA - 6, adjustedA - 1.16 * adjustedB - 13, adjustedA - 54)
        const excessB = Math.max(0, adjustedB - meanB - 6, adjustedB - 0.74 * adjustedA - 8, adjustedB - 46)
        const removeA = red * Math.min(32, 0.61 * excessA)
        const removeB = yellow * Math.min(28, 0.6 * excessB)
        tint(
          out,
          i,
          safe * (da + even * 0.56 * limit(a - u, 22) - removeA),
          safe * (db + even * 0.56 * limit(t - v, 22) - removeB),
        )
      }
      if (lift) {
        const delta = 0.38 * Math.max(0, upper - Y - 3) + 12 * fade((187 - Y) / 112)
        dodge(out, i, safe * lift * Math.min(29, delta))
      }
    }
  }
}
