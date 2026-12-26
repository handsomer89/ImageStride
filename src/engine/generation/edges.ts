import { limit } from './geometry.ts'

// Change the colours of the synthetic layer only. In a partially covered
// pixel the old colour is S = (1-a)F + aB, for a background opacity a.
// Compositing N + (S - B) over S at a yields S + a(N - B). This removes
// more of the old backdrop than alpha mixing alone, especially around hair.
// Borrow the new colour from the same nearby confident backdrop position
// to avoid compositing a second, slightly shifted outline onto the first.
export function cleanMatte(source: ImageData, generated: ImageData, alpha: Uint8Array, sky = false) {
  const { width, height, data: src } = source
  if (width !== generated.width || height !== generated.height || alpha.length !== width * height)
    throw Error('背景选区与画幅不匹配')
  const dst = generated.data
  const reach = sky ? Math.min(128, Math.max(16, Math.max(width, height) / 12)) : 16
  for (let y = 0, i = 0; y < height; y++)
    for (let x = 0; x < width; x++, i++) {
      const a = alpha[i],
        p = i * 4
      if (a === 0 || src[p + 3] !== 255 || (a >= 250 && (!sky || dst[p + 3] >= 250))) continue
      let best = Infinity,
        at = -1
      for (let radius = 1; radius <= reach && radius * radius * 5 < best; radius *= 2) {
        for (let v = y - radius; v <= y + radius; v += radius) {
          if (v < 0 || v >= height) continue
          for (let u = x - radius; u <= x + radius; u += radius) {
            if (u < 0 || u >= width) continue
            const j = v * width + u,
              q = j * 4
            if (alpha[j] < 250 || src[q + 3] !== 255 || dst[q + 3] !== 255) continue
            const distance =
              (src[p] - src[q]) ** 2 + (src[p + 1] - src[q + 1]) ** 2 + (src[p + 2] - src[q + 2]) ** 2
            const score = distance + 5 * ((u - x) ** 2 + (v - y) ** 2)
            if (score < best) {
              best = score
              at = q
            }
          }
        }
      }
      if (at < 0) continue
      // The decoder can shrink a sky cutout by several pixels, leaving old
      // sky between strands. Extend an opaque neighbour into just these gaps
      // and let the ORIGINAL (possibly hand-erased) matte bound the result.
      const recover = sky && dst[p + 3] < a && a - dst[p + 3] > 8
      const weight = recover ? 1 : limit((250 - a) / 46, 0, 1)
      for (let k = 0; k < 3; k++) {
        // A confidence ramp prevents isolated strands turning into hard lines.
        const q = dst[at + k] + (sky ? 1 : 0.82) * (src[p + k] - src[at + k])
        dst[p + k] += weight * (q - dst[p + k])
      }
      // Newly restored pixels can never become the reference for another.
      if (recover) dst[p + 3] = Math.min(249, a)
    }
}

// A strip holds one original border coordinate from the diffusion result,
// plus only the newly generated exterior. A short, one-sided colour correction
// smooths the join without replacing any of the original rectangle's pixels.
export function blendStrip(strip: ImageData, border: ImageData, vertical: boolean, leading: boolean) {
  const { width, height, data } = strip
  const depth = (vertical ? width : height) - 1
  const count = vertical ? height : width
  if (depth < 1 || border.data.length !== count * 4) throw Error('缺少扩图外沿')
  const stride = vertical ? 4 : 4 * width
  const advance = vertical ? 4 * width : 4
  const start = leading ? stride * depth : 0
  const direction = leading ? -stride : stride
  const delta = new Float32Array(3 * count)
  for (let i = 0, p = start; i < count; i++, p += advance) {
    if (border.data[4 * i + 3] < 255 || data[p + 3] < 255) continue
    for (let k = 0; k < 3; k++) delta[3 * i + k] = limit(border.data[4 * i + k] - data[p + k], -55, 55)
  }
  // Diffuse residuals along the edge away from the join. This prevents
  // individual strands or sensor noise being extruded as horizontal streaks.
  const blurred = new Float32Array(delta.length)
  for (let row = 1; row <= depth; row++) {
    const t = (row - 1) / depth
    const weight = (1 - t) ** 2 * (1 + 2 * t)
    for (let i = 0, p = start + row * direction; i < count; i++, p += advance) {
      for (let k = 0; k < 3; k++) {
        const n = 3 * i + k
        const smooth = (delta[n] * 2 + delta[i ? n - 3 : n] + delta[i + 1 < count ? n + 3 : n]) / 4
        blurred[n] = smooth
        data[p + k] += weight * (row === 1 ? delta[n] : smooth)
      }
    }
    delta.set(blurred)
  }
}

export function matchExtension(
  ctx: CanvasRenderingContext2D,
  source: HTMLCanvasElement,
  x: number,
  y: number,
) {
  const { width: w, height: h } = source
  const original = source.getContext('2d')!
  const depth = Math.max(3, Math.min(64, Math.round(Math.min(w, h) / 45)))
  for (const vertical of [true, false])
    for (const leading of [true, false]) {
      const size = vertical ? w : h
      const start = vertical ? x : y
      const end = leading ? 0 : size - 1
      const d = Math.min(
        depth,
        leading ? start : (vertical ? ctx.canvas.width : ctx.canvas.height) - start - size,
      )
      if (d <= 0) continue
      const offset = start + end - (leading ? d : 0)
      const px = vertical ? offset : x,
        py = vertical ? y : offset
      const strip = ctx.getImageData(px, py, vertical ? d + 1 : w, vertical ? h : d + 1)
      const border = original.getImageData(
        vertical ? end : 0,
        vertical ? 0 : end,
        vertical ? 1 : w,
        vertical ? h : 1,
      )
      blendStrip(strip, border, vertical, leading)
      ctx.putImageData(strip, px, py)
    }
}
