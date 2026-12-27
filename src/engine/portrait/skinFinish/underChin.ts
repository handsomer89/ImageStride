import { fade } from './area.ts'

export type JawBand = {
  guide: Float32Array
  field: Float32Array
  breaks: Uint16Array
  w: number
  h: number
  half: number
  scale: number
}

// A chin crease is not the whole shadow of a jaw. Follow two separate
// valleys along an unrolled skin strip. Neither a smooth fall-off nor a
// single strong contour is sufficient evidence for the second one.
type Pair = { first: number; second: number; ridge: number; end: number; confidence: number }

function findPair(band: JawBand, x: number, mid: number): Pair | undefined {
  const { w, scale, guide, breaks } = band
  const at = (y: number) => 4 * (y * w + x)
  const l = (y: number) => guide[at(y)]
  const step = Math.max(2, Math.round(scale * 0.012))
  const limit = Math.ceil(scale * 0.168)
  let height = 0
  // At the first row the triangular filter has half support. A narrow
  // shadow after sharpening can also reduce skin confidence. Both flanks
  // still require confident skin and no gap or hard edge in between.
  while (height <= limit && breaks[height * w + x] === 0 && guide[at(height) + 3] > 0.38) height++
  if (height < 5 * step) return
  let first = 0
  const last = Math.min(height - 4 * step, Math.floor(0.05 * scale))
  for (let y = 1; y <= last; y++) if (l(y) < l(first)) first = y
  const threshold = Math.max(5, mid * 0.032)
  if (first < 1 || l(0) - l(first) < threshold * 0.45) return
  let ridge = first + step
  let best: Pair | undefined
  for (let y = first + step * 2; y + step < height; y++) {
    if (l(y - step) > l(ridge)) ridge = y - step
    if (l(y) > l(y - 1) || l(y) > l(y + 1) || y - first > scale * 0.105) continue
    if (l(ridge) - l(first) < threshold * 1.5 || l(ridge) - l(y) < threshold) continue
    let end = y + step
    for (let i = end + 1; i < Math.min(height, y + 4 * step); i++) if (l(i) > l(end)) end = i
    if (guide[at(ridge) + 3] < 0.81 || guide[at(end) + 3] < 0.81) continue
    const gap = Math.min(l(end), l(ridge)) - l(y)
    const depth = l(ridge) - l(first)
    if (depth > mid * 0.53 || gap > mid * 0.48 || gap < threshold) continue
    const confidence =
      fade((gap - threshold) / threshold) * fade((depth - threshold * 1.5) / (threshold * 1.6))
    if (confidence > (best?.confidence ?? 0)) best = { first, second: y, ridge, end, confidence }
  }
  return best
}

// A chain, jewellery and isolated spots can mimic part of the vertical
// profile. Require both folds to continue across the face. The smoothed
// guide is only used to estimate illumination. Native texture stays in place.
export function softenChin(band: JawBand, mid: number, strength: number) {
  if (!strength || band.scale < 105) return false
  const { guide, field, w, scale, half } = band
  const pairs = Array.from({ length: w }, (_, x) => findPair(band, x, mid))
  if (pairs.filter(Boolean).length < 0.12 * scale) return false
  const span = Math.max(4, Math.round(scale * 0.048))
  const support = new Float32Array(w)
  for (let x = span; x < w - span; x++) {
    const pair = pairs[x]
    if (!pair) continue
    let left = 0,
      right = 0
    for (let i = x - span; i <= x + span; i++) {
      const q = pairs[i]
      if (
        !q ||
        Math.abs(pair.first - q.first) > scale * 0.02 ||
        Math.abs(pair.second - q.second) > scale * 0.023
      )
        continue
      if (i < x) left += q.confidence
      if (i > x) right += q.confidence
    }
    support[x] = fade(Math.min(left, right) / (span * 0.48))
  }
  const rows = Math.ceil(0.168 * scale) + 1
  const lightMap = new Float32Array(rows * w)
  const cap = Math.min(40, mid * 0.24)
  for (let x = span; x < w - span; x++) {
    const pair = pairs[x]
    if (!pair || !support[x]) continue
    const { first, second, ridge, end, confidence } = pair
    const at = (y: number) => 4 * (y * w + x)
    const taper = fade((half - span - Math.abs(x - half)) / (0.133 * scale))
    const gain = strength * confidence * support[x] * taper
    const lip = guide[at(ridge)]
    const mainTarget = lip - 0.22 * (lip - guide[at(first)])
    const tailTarget = lip + 0.36 * (guide[at(end)] - lip)
    for (let y = 1; y < end; y++) {
      const p = at(y)
      const towards = fade((y - first) / (second - first))
      const target = mainTarget + (tailTarget - mainTarget) * towards
      const falloff = fade(y / Math.max(first * 0.84, 1)) * fade((end - y) / (end - second))
      const light = Math.min(cap, target - guide[p]) * gain * falloff
      if (light > 0) lightMap[y * w + x] = light
    }
  }
  // Low-contrast valleys can fall short of the detector on alternate
  // columns. Smooth their gain along the arc, without averaging pixels or
  // crossing a collar. Skin colour is borrowed from the same column.
  let active = false
  const radius = Math.max(2, Math.round(scale * 0.017))
  const denom = (radius + 1) ** 2
  for (let y = 1; y < rows; y++)
    for (let x = span; x < w - span; x++) {
      const j = y * w + x,
        p = j * 4
      if (band.breaks[j] || guide[p + 3] < 0.38) continue
      let sum = 0
      for (let dx = -radius; dx <= radius; dx++) sum += lightMap[j + dx] * (radius + 1 - Math.abs(dx))
      const light = sum / denom
      if (light < 0.45 || field[p] >= light) continue
      active = true
      field[p] = light
      field[p + 3] = strength * fade(light / (14 * strength))
      const ridge = pairs[x]?.ridge
      for (let k = 1; k <= 2; k++) {
        const tint = ridge ? guide[4 * (ridge * w + x) + k] - guide[p + k] : 0
        field[p + k] = Math.max(-light * 0.26, Math.min(light * 0.26, strength * tint * 0.47))
      }
    }
  return active
}
