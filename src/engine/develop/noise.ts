import { noiseParams, sharpParams, hasMicro, hasNoise, type DevelopSettings } from './settings.ts'
import { reduceBlotches, type DevelopPixels } from './chroma.ts'
const clamp = (v: number) => Math.max(0, Math.min(1, v))
const luma = (r: number, g: number, b: number) => r * 0.299 + g * 0.587 + b * 0.114

// Operate in (Y, R-Y, B-Y), using independent range kernels so neutral grain
// and colour speckles can be removed separately. Never sample hidden RGB.
export function reduceNoise(input: ImageData, settings: DevelopSettings) {
  if (!hasNoise(settings)) return input
  const out = new ImageData(input.width, input.height)
  noiseInto(input, out, settings)
  return out
}

export function noiseInto(input: DevelopPixels, out: DevelopPixels, settings: DevelopSettings) {
  const { data: d, width: w, height: h } = input
  const dst = out.data
  const floating = dst instanceof Float32Array
  const p = noiseParams(settings)
  for (let y = 0, i = 0; y < h; y++)
    for (let x = 0; x < w; x++, i += 4) {
      const r = d[i],
        g = d[i + 1],
        b = d[i + 2],
        a = d[i + 3]
      dst[i + 3] = a
      if (!a) {
        dst[i] = r
        dst[i + 1] = g
        dst[i + 2] = b
        continue
      }
      const y0 = luma(r, g, b),
        cr = r - y0,
        cb = b - y0
      let dy = 0,
        dr = 0,
        db = 0,
        wY = 1,
        wC = 1,
        variance = 0
      for (let ring = 0; ring < 3; ring++) {
        if (ring === 2 && !p.chroma) break
        const step = ring === 0 ? 1 : ring === 1 ? 2 : p.step
        for (let u = -1; u <= 1; u++)
          for (let v = -1; v <= 1; v++) {
            if (!u && !v) continue
            const xx = x + step * u,
              yy = y + step * v
            if (xx < 0 || xx >= w || yy < 0 || yy >= h) continue
            const j = (yy * w + xx) * 4
            if (!d[j + 3]) continue
            const l = luma(d[j], d[j + 1], d[j + 2])
            const diff = l - y0,
              red = d[j] - l - cr,
              blue = d[j + 2] - l - cb
            const space = ((u && v ? 0.65 : 1) * d[j + 3]) / 255
            const tone = diff * diff
            const colour = red * red + blue * blue
            if (ring < 2 && p.luma) {
              const denom = 1 + tone * p.invY + colour * 0.000064
              const weight = (space * (ring ? 0.48 : 1)) / (denom * denom)
              wY += weight
              dy += weight * diff
              variance += weight * tone
            }
            if (p.chroma) {
              const denom = 1 + tone * 0.00028 + colour * p.invC
              const weight = (space * (ring === 2 ? p.smooth : ring ? 0.7 : 1)) / (denom * denom)
              wC += weight
              dr += weight * red
              db += weight * blue
            }
          }
      }
      const local = variance / wY
      const bump = (dy / wY) * p.luma * (1 - (p.contrast * local) / (local + 45))
      const red = (dr / wC) * p.chroma,
        blue = (db / wC) * p.chroma
      const nr = r + bump + red, ng = g + bump - (0.299 * red + 0.114 * blue) / 0.587, nb = b + bump + blue
      dst[i] = floating ? Math.max(0, Math.min(255, nr)) : nr
      dst[i + 1] = floating ? Math.max(0, Math.min(255, ng)) : ng
      dst[i + 2] = floating ? Math.max(0, Math.min(255, nb)) : nb
    }
}

// Isolate low-contrast relief in bright materials. A sample across a seam,
// a dark background or a hole in a layer cannot brighten the other side.
// A softened centre keeps single-pixel grain out of the detail signal.
function brightContrast(input: DevelopPixels, x: number, y: number, mid: number, soft: number, gain: number) {
  if (mid <= 128 || mid >= 255) return 0
  const { data: d, width: w, height: h } = input
  const core = mid + Math.max(-2, Math.min(2, soft - mid)) * 0.78 * clamp((10 - Math.abs(soft - mid)) / 6)
  let delta = 0,
    mass = 1
  for (let ring = 0; ring < 3; ring++) {
    const step = ring === 0 ? 3 : ring === 1 ? 7 : 12
    for (let u = -1; u <= 1; u++)
      for (let v = -1; v <= 1; v++) {
        if (!u && !v) continue
        const xx = x + u * step,
          yy = y + v * step
        if (xx < 0 || xx >= w || yy < 0 || yy >= h) continue
        const j = (yy * w + xx) * 4
        const diff = core - luma(d[j], d[j + 1], d[j + 2])
        const support = Math.max(0, 1 - (diff * diff) / (44 * 44))
        const weight = support * support * (d[j + 3] / 255) * (u && v ? 0.72 : 1)
        mass += weight
        delta += diff * weight
      }
  }
  const gate = clamp((mid - 128) / 76) * clamp((255 - mid) / 12)
  return Math.max(-19, Math.min(16, (gain * gate * delta) / mass))
}

// Luminance-only sharpening avoids coloured halos. Larger scales separate
// texture from local contrast. Masked regions can be previewed independently.
export function adjustMicro(input: ImageData, v: DevelopSettings, edges = false) {
  if (!edges && !hasMicro(v)) return input
  const out = new ImageData(input.width, input.height)
  microInto(input, out, v, edges)
  return out
}

export function microInto(input: DevelopPixels, out: DevelopPixels, v: DevelopSettings, edges = false) {
  const { data: d, width: w, height: h } = input
  const p = sharpParams(v), dst = out.data
  function blur(x: number, y: number, k: number, mid: number) {
    let sum = 0,
      n = 0
    for (let u = -1; u <= 1; u++)
      for (let v = -1; v <= 1; v++) {
        const xx = x + u * k,
          yy = y + v * k
        if (xx < 0 || xx >= w || yy < 0 || yy >= h) continue
        const j = (yy * w + xx) * 4
        const weight = (u ? 1 : 2) * (v ? 1 : 2) * d[j + 3]
        sum += luma(d[j], d[j + 1], d[j + 2]) * weight
        n += weight
      }
    return n ? sum / n : mid
  }
  for (let y = 0, i = 0; y < h; y++)
    for (let x = 0; x < w; x++, i += 4) {
      const r = d[i],
        g = d[i + 1],
        b = d[i + 2]
      dst[i + 3] = d[i + 3]
      if (!d[i + 3]) {
        dst[i] = r
        dst[i + 1] = g
        dst[i + 2] = b
        continue
      }
      const l = luma(r, g, b)
      const low1 = blur(x, y, 1, l),
        low2 = blur(x, y, 2, l)
      const micro = l - low1
      let low = low1 + (low2 - low1) * p.radius2
      if (p.radius3) low += (blur(x, y, 3, l) - low2) * p.radius3
      const delta = low2 - l
      const mask =
        p.mask <= 0
          ? 1
          : clamp((Math.abs(micro) + Math.abs(delta) - p.mask * p.mask * 22) / (1 + 10 * p.mask))
      if (edges) {
        dst[i] = dst[i + 1] = dst[i + 2] = 255 * mask
        continue
      }
      const sharpen = p.gain * mask * p.radiusScale * ((l - low) * 0.88 + micro * p.detail * 0.86)
      const medium = p.texture || p.clarity ? blur(x, y, 4, l) : l
      const broad = p.clarity ? (blur(x, y, 8, l) + blur(x, y, 12, l) + blur(x, y, 16, l)) / 3 : l
      const clarity = p.clarity * Math.max(-42, Math.min(42, medium - broad))
      const texture = p.texture * Math.max(-24, Math.min(24, low1 - medium))
      let lift = sharpen + texture + clarity
      if (p.brightDetail) {
        const boost = brightContrast(input, x, y, l, low1, p.brightDetail)
        const room =
          boost > 0 ? Math.max(0, 255 - Math.max(r, g, b) - lift) : Math.max(0, Math.min(r, g, b) + lift)
        lift += Math.min(room, Math.max(-room, boost))
      }
      dst[i] = r + lift + p.dehaze * (r - 170)
      dst[i + 1] = g + lift + p.dehaze * (g - 170)
      dst[i + 2] = b + lift + p.dehaze * (b - 170)
    }
}
export function developCpu(input: ImageData, v: DevelopSettings, edges = false) {
  return adjustMicro(reduceBlotches(reduceNoise(input, v), v.blotches ?? 0), v, edges)
}
