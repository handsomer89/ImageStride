import type { Channel, Level } from './settings.ts'

export function levelHistogram(image: ImageData, channel: Channel) {
  const bins = new Uint32Array(256)
  const pixels = image.data
  const component = channel === 'red' ? 0 : channel === 'green' ? 1 : channel === 'blue' ? 2 : -1
  for (let i = 0; i < pixels.length; i += 4) {
    if (!pixels[i + 3]) continue
    const value =
      component < 0
        ? Math.round(0.299 * pixels[i] + 0.587 * pixels[i + 1] + 0.114 * pixels[i + 2])
        : pixels[i + component]
    bins[value]++
  }
  return bins
}

// Measure the displayed preview, trimming very small extreme populations.
// Invert the current levels curve so repeating "Auto" on a corrected
// histogram does not reset the correction. Other post effects remain baked
// into the measurement, which makes this an estimate, not a RAW calibration.
export function autoLevels(bins: Uint32Array, level: Level): Level | undefined {
  const count = bins.reduce((a, n) => a + n, 0)
  if (!count || bins.length !== 256 || level.outputBlack === level.outputWhite) return
  const trim = count * 0.003
  let low = 0,
    high = 255,
    lower = 0,
    upper = 0
  while (low < 255 && lower + bins[low] <= trim) lower += bins[low++]
  while (high > 0 && upper + bins[high] <= trim) upper += bins[high--]
  if (high - low < 16) return
  const invert = (y: number) => {
    const t = (y - level.outputBlack) / (level.outputWhite - level.outputBlack)
    return Math.round(level.black + (level.white - level.black) * Math.min(1, Math.max(0, t)) ** level.gamma)
  }
  const a = invert(low),
    b = invert(high)
  if (Math.abs(a - b) < 16) return
  return { ...level, black: Math.min(a, b), white: Math.max(a, b) }
}

export function midpoint(level: Level) {
  return level.black + (level.white - level.black) * 0.5 ** level.gamma
}

export function moveLevel(level: Level, handle: 'black' | 'gamma' | 'white', x: number) {
  if (handle === 'gamma') {
    const u = (x - level.black) / (level.white - level.black)
    const gamma = Math.log2(1 / Math.max(0.0001, u))
    return { ...level, gamma: Math.max(0.1, Math.min(9.99, Math.round(gamma * 100) / 100)) }
  }
  return handle === 'black'
    ? { ...level, black: Math.max(0, Math.min(level.white - 1, Math.round(x))) }
    : { ...level, white: Math.min(255, Math.max(level.black + 1, Math.round(x))) }
}
