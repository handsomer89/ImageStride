// A wall grid or a thin rail can disappear completely behind a shoulder, with
// its nearest visible continuation far from the newly revealed strip. Only
// accept an extended straight run when both flanks, polarity, colour and
// coverage agree over a substantial span. More complex scenes use local rays.
export function lineProbe(
  length: number,
  span: number,
  step: number,
  source: (i: number) => number,
  at: (x: number, y: number) => number,
  vertical: boolean,
  means?: Float64Array,
) {
  const colors = new Int32Array(length)
  const start = new Int32Array(length)
  const end = new Int32Array(length)
  const probes = Math.min(103, span)
  const radius = Math.max(3, Math.min(32, Math.round(step * 1.25)))
  const luma = (i: number) => (3 * source(i) + 6 * source(i + 1) + source(i + 2)) * 0.1
  function evaluate(x: number) {
    if (x < radius || x + radius >= length) return -1
    let samples = 0,
      dark = 0,
      light = 0,
      both = 0,
      red = 0,
      green = 0,
      blue = 0,
      squares = 0
    let lo = span,
      hi = 0
    for (let i = 0; i < probes; i++) {
      const y = Math.floor(((i + 0.5) * span) / probes)
      const c = vertical ? at(x, y) : at(y, x)
      if (c < 0) continue
      const a = vertical ? at(x - radius, y) : at(y, x - radius)
      const b = vertical ? at(x + radius, y) : at(y, x + radius)
      if (a < 0 && b < 0) continue
      samples++
      // One flank can be behind the subject. Its visible counterpart can
      // extend an already corroborated run, but cannot establish one alone.
      const p = luma(a < 0 ? b : a) - luma(c),
        q = luma(b < 0 ? a : b) - luma(c)
      if (p > 18 && q > 18) dark++
      else if (p < -18 && q < -18) light++
      else continue
      const r = source(c),
        g = source(c + 1),
        bl = source(c + 2)
      if (a >= 0 && b >= 0) both++
      red += r
      green += g
      blue += bl
      squares += r * r + g * g + bl * bl
      lo = Math.min(lo, y)
      hi = Math.max(hi, y)
    }
    const count = dark + light
    if (
      count < 9 ||
      both < Math.max(5, count * 0.34) ||
      Math.max(light, dark) < 0.78 * samples ||
      hi - lo < 0.24 * span
    )
      return -1
    const variance = (squares - (red * red + green * green + blue * blue) / count) / count
    if (variance > 144) return -1
    start[x] = lo - Math.max(radius, Math.ceil(0.07 * span))
    end[x] = hi + Math.max(radius, Math.ceil(0.07 * span))
    // The packed colour is only a line identity check on RGB16. Keep
    // the verified mean itself unrounded for the revealed background.
    if (means) {
      means[3 * x] = red / count
      means[3 * x + 1] = green / count
      means[3 * x + 2] = blue / count
    }
    return 1 + ((Math.round(red / count) << 16) | (Math.round(green / count) << 8) | Math.round(blue / count))
  }
  return (x: number, y: number) => {
    const rgb = (colors[x] ||= evaluate(x))
    return rgb > 0 && y >= start[x] && y <= end[x] ? rgb - 1 : -1
  }
}
