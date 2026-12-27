import { colorGains, defaults, softCoordinate, tonalDelta, type Adjustments } from '../imaging.ts'

type Repair = Pick<Adjustments, 'exposure' | 'highlights' | 'shadows' | 'contrast'>
const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n))
function rise(n: number, lo: number, hi: number) {
  const t = clamp((n - lo) / (hi - lo), 0, 1)
  return t * t * (3 - 2 * t)
}

// Fractional trimming avoids a sudden EV jump when one side of a two-tone
// scene happens to cross 50%. A small lamp should not meter an entire room.
function middle(hist: Float64Array, weight: number) {
  const lo = weight * 0.12,
    hi = weight * 0.88
  let sum = 0,
    seen = 0
  for (let i = 0; i < hist.length && seen < hi; i++) {
    const end = seen + hist[i]
    sum += i * Math.max(0, Math.min(hi, end) - Math.max(lo, seen))
    seen = end
  }
  return sum / (hi - lo)
}

function shift(level: number, lo: number, hi: number) {
  const source = clamp(level, 16, 239)
  return softCoordinate(clamp(source, lo, hi)) - softCoordinate(source)
}

// Soft exposure preserves black and white, but the following luminance
// adjustment is added equally to all three channels. Check the exact shared
// renderer tables before lifting a saturated red cloth or dimming a yellow
// highlight. Ignore isolated outliers covering at most 0.05% of the sample.
function protectChannels(pixels: Uint8ClampedArray, weight: number, settings: Repair): Repair {
  if (!settings.shadows && !settings.highlights && !settings.contrast) return settings
  const tolerance = weight * 0.0005
  for (let step = 0; step < 4; step++) {
    const values = { ...defaults, ...settings }
    const gains = colorGains(values, true).red
    const tone = tonalDelta(values)
    let capped = 0,
      crushed = 0
    for (let i = 0; i + 3 < pixels.length; i += 4) {
      const a = pixels[i + 3]
      if (!a) continue
      const r = pixels[i],
        g = pixels[i + 1],
        b = pixels[i + 2]
      const y = 0.299 * gains[r] + 0.587 * gains[g] + 0.114 * gains[b]
      const d = tone[Math.round(y * 16)]
      if (
        d > 0 &&
        ((r < 255 && gains[r] + d > 254.5) ||
          (g < 255 && gains[g] + d > 254.5) ||
          (b < 255 && gains[b] + d > 254.5))
      )
        capped += a * a
      if (
        d < 0 &&
        ((r > 0 && gains[r] + d <= 0.5) || (g > 0 && gains[g] + d <= 0.5) || (b > 0 && gains[b] + d <= 0.5))
      )
        crushed += a * a
    }
    if (capped <= tolerance && crushed <= tolerance) break
    // At ±0.62 EV or less, the soft curve alone leaves levels 1…254
    // inside that interval, even with 8-bit output rounding.
    if (step === 3)
      return { exposure: Math.min(0.18, settings.exposure), highlights: 0, shadows: 0, contrast: 0 }
    if (capped > tolerance) settings.shadows = Math.floor(settings.shadows / 2)
    if (crushed > tolerance) {
      settings.highlights = Math.ceil(settings.highlights / 2) || 0
      // Weaken the lift as highlight compensation is withdrawn.
      if (settings.exposure > 0) settings.exposure = Math.round(settings.exposure * 75) / 100
    }
    settings.contrast = Math.floor(settings.contrast / 2)
  }
  return settings
}

/** Meter the unedited RGBA preview. Apply the returned four values with softExposure enabled. */
export function exposureRepair(pixels: Uint8ClampedArray): Repair {
  const scene = new Float64Array(256),
    warm = new Float64Array(256)
  let total = 0,
    usable = 0,
    warmWeight = 0,
    colour = 0,
    dark = 0,
    bright = 0,
    mid = 0,
    deep = 0
  for (let i = 0; i + 3 < pixels.length; i += 4) {
    const a = pixels[i + 3]
    if (!a) continue
    const weight = a * a
    const r = pixels[i],
      g = pixels[i + 1],
      b = pixels[i + 2]
    const max = Math.max(r, g, b),
      range = max - Math.min(r, g, b)
    const y = 0.299 * r + 0.587 * g + 0.114 * b
    const vivid = rise(range / Math.max(30, max), 0.37, 0.78)
    total += weight
    colour += weight * vivid
    dark += weight * rise(y, 8, 29) * (1 - rise(y, 76, 114)) * (1 - 0.8 * vivid)
    mid += weight * rise(y, 85, 127) * (1 - rise(y, 157, 192))
    bright += weight * rise(y, 174, 222)
    deep += weight * (1 - rise(y, 28, 85))

    // Minimise the influence of clipped fields and large, highly saturated
    // backgrounds. Include channel headroom in the brightness of vivid colours.
    const confidence = weight * rise(y, 5, 28) * (1 - rise(y, 235, 254))
    const vote = confidence * (1 - 0.86 * vivid)
    scene[Math.round(y + 0.46 * vivid * (max - y))] += vote
    usable += vote

    // A second meter for moderately warm midtones. These may be
    // walls or wood as well as skin: no face identification is assumed.
    if (r > g && g >= b && g > r * 0.48) {
      const v = confidence * rise(r - b, 9, 24) * (1 - rise(r - b, 76, 113)) * (1 - rise(r - g, 43, 69))
      warm[Math.round(y)] += v
      warmWeight += v
    }
  }
  if (!total || usable < total * 0.006) return { exposure: 0, highlights: 0, shadows: 0, contrast: 0 }

  const centre = middle(scene, usable)
  const saturation = colour / total
  const warmShare = warmWeight / total
  const confidence = rise(warmShare, 0.008, 0.05) * (1 - rise(warmShare, 0.48, 0.85))
  const warmLevel = warmWeight ? middle(warm, warmWeight) : centre
  const bias = confidence * (0.6 + 0.15 * saturation)
  const general = clamp(0.7 * shift(centre, 112, 158), -0.66, 0.64)
  // Saturated backdrops often add coloured bounce light. Keep a lower
  // target in those scenes to avoid lifting the entire red channel.
  const warmTarget = 132 - 25 * saturation * saturation
  const subject = clamp(0.9 * shift(warmLevel, warmTarget, 164), -0.6, 0.6)
  const estimate = general * (1 - bias) + subject * bias

  // A bright background and a dark subject call for opposite adjustments.
  // Avoid treating a continuous, well exposed ramp as two separate modes.
  const lights = bright / total
  const split =
    rise(dark / total, 0.022, 0.11) * rise(lights, 0.12, 0.34) * (1 - rise(mid / total, 0.06, 0.26))
  const warmShadow = confidence * (1 - rise(warmLevel, 72, 119)) * rise(lights, 0.18, 0.4)
  // Dark hair against bright skin and sky can mimic a backlit subject.
  const brightWarm = rise(warmShare, 0.025, 0.1) * rise(warmLevel, 149, 189)
  const backlit = Math.max(split * (1 - brightWarm), warmShadow)
  const night = rise(deep / total, 0.55, 0.95)
  const maxLift = 0.6 - 0.35 * night - 0.18 * saturation
  const ev = clamp(estimate * (1 - backlit) + 0.19 * backlit, -0.62, maxLift)
  const exposure = Math.abs(ev) < 0.025 ? 0 : Math.round(ev * 100) / 100
  const guard = rise(lights, 0.002, 0.055)
  const highKey = rise(lights, 0.32, 0.78) * (1 - 0.9 * backlit)
  const under = rise(109 - centre, 0, 58) * (1 - night)
  const keepDark = 34 * Math.max(0, -exposure) * rise(dark / total, 0.025, 0.2)
  const lift = 35 * backlit + 14 * under * (1 - backlit) + keepDark
  const shadows = Math.round(lift * (1 - 0.6 * saturation))
  const highlights = -Math.round(guard * Math.max(0, exposure) * 79 + 20 * backlit + 17 * highKey) || 0
  const contrast = Math.round(5 * under * (1 - backlit) * (1 - saturation))
  return protectChannels(pixels, total, { exposure, highlights, shadows, contrast })
}
