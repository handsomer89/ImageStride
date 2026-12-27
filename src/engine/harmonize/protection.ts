type Region = { rb: number; mg: number }
type Channel = [number, number, number]
export type LightProfile = {
  // In-memory measurements, discarded on closing the preview dialog.
  zones: Array<Region | undefined>
  texture?: Channel
  whiteLoss: number
  darkLoss: number
}
type LightFrame = Pick<ImageData, 'data' | 'width' | 'height'>
type Zone = { samples: number; weight: number; rb: number; mg: number }

function percentile(hist: Uint32Array, count: number) {
  let left = count * 0.9
  for (let value = 0; value < 256; value++) if ((left -= hist[value]) <= 0) return value
  return 255
}

// Ignore large jumps across a subject silhouette, red fabric or a window
// edge. Smaller same-colour differences identify folds and other white detail.
function textureAt(frame: LightFrame, x: number, y: number, index: number, spacing: number) {
  const { width, height, data } = frame
  const delta = (j: number) => {
    if (data[j + 3] < 192) return false
    const dr = data[index] - data[j],
      dg = data[index + 1] - data[j + 1],
      db = data[index + 2] - data[j + 2]
    const strength = Math.abs(dr + 2 * dg + db)
    return strength >= 10 && strength <= 132 && Math.max(dr, dg, db) - Math.min(dr, dg, db) < 13
  }
  return (
    (x + spacing < width && delta(index + spacing * 4)) ||
    (y + spacing < height && delta(index + spacing * 4 * width))
  )
}

export function profileSampler(frame: LightFrame) {
  const spacing = Math.max(1, Math.round(Math.max(frame.width, frame.height) / 420))
  const zones: Zone[] = Array.from({ length: 12 }, () => ({ samples: 0, weight: 0, rb: 0, mg: 0 }))
  const hist = [new Uint32Array(256), new Uint32Array(256), new Uint32Array(256)]
  let count = 0,
    texture = 0,
    clipped = 0,
    dark = 0
  let zone = zones[0]
  function sample(x: number, y: number, i: number, lum: number, lo: number, hi: number) {
    count++
    zone = zones[Math.floor((3 * y) / frame.height) * 4 + Math.floor((4 * x) / frame.width)]
    zone.samples++
    if (hi === 255 && lo >= 180) clipped++
    if (hi < 12) dark++
    if (lum < 169 || lo < 121 || hi >= 254 || hi - lo > 75 || !textureAt(frame, x, y, i, spacing)) return
    for (let c = 0; c < 3; c++) hist[c][frame.data[i + c]]++
    texture++
  }
  function neutral(rb: number, mg: number, weight: number) {
    zone.weight += weight
    zone.rb += rb * weight
    zone.mg += mg * weight
  }
  function finish(): LightProfile {
    return {
      zones: zones.map((z) =>
        z.weight >= Math.max(8, z.samples * 0.012) ? { rb: z.rb / z.weight, mg: z.mg / z.weight } : undefined,
      ),
      whiteLoss: clipped / Math.max(1, count),
      darkLoss: dark / Math.max(1, count),
      texture:
        texture >= Math.max(16, count * 0.002)
          ? [percentile(hist[0], texture), percentile(hist[1], texture), percentile(hist[2], texture)]
          : undefined,
    }
  }
  return { sample, neutral, finish }
}

// A single camera-balance adjustment hurts one side of the picture when
// different parts of the scene require strongly opposed chromatic shifts.
export function opposedCast(reference?: LightProfile, source?: LightProfile) {
  if (!reference || !source) return false
  let cool = 0,
    warm = 0,
    green = 0,
    magenta = 0,
    pairs = 0
  for (const [i, ref] of reference.zones.entries()) {
    const src = source.zones[i]
    if (!ref || !src) continue
    pairs++
    const rb = ref.rb - src.rb,
      mg = ref.mg - src.mg
    if (rb < -0.18) cool++
    if (rb > 0.18) warm++
    if (mg < -0.105) green++
    if (mg > 0.105) magenta++
  }
  const n = Math.max(2, Math.ceil(pairs * 0.21))
  return (cool >= n && warm >= n) || (green >= n && magenta >= n)
}

export function preserveTexture(peaks: Channel, light: number, temp: number, tint: number) {
  // Per-channel limits matter: cooling an orange dress can leave the
  // already bright red channel alone while boosting blue quite safely.
  const gains = [0.006 * temp + 0.003 * tint, -0.004 * tint, -0.008 * temp + 0.003 * tint]
  // Only highlights above the linear sRGB toe are sampled, so their
  // linear-light headroom follows this power-law segment exactly.
  const limits = peaks.map((peak) => Math.max(0, 2.4 * Math.log2((250 + 14.025) / (peak + 14.025))))
  let scale = 1
  for (let i = 0; i < 3; i++) {
    if (gains[i] > 0) scale = Math.min(scale, (limits[i] - Math.min(0, light)) / gains[i])
  }
  let safe = light
  for (let i = 0; i < 3; i++) safe = Math.min(safe, limits[i] - gains[i] * scale)
  safe = light <= 0 ? light : Math.max(0, safe)
  // A small drift within the ordinary 8-bit rounding error needs no warning.
  const guarded = light - safe > 0.024 || (1 - scale) * Math.max(Math.abs(temp), Math.abs(tint)) > 1
  return { light: safe, temp: scale * temp, tint: scale * tint, guarded }
}
