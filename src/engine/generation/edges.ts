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

// The first sample is the model's overlap with the original boundary.
// Only write towards the outside. Read two original lines when available
// to estimate the outgoing slope, never to tile or mirror their pixels.
export function blendStrip(strip: ImageData, border: ImageData, vertical: boolean, leading: boolean) {
  const { width, height, data } = strip
  const depth = (vertical ? width : height) - 1
  const count = vertical ? height : width
  const lines = vertical ? border.width : border.height
  const src = border.data
  if (
    depth < 1 ||
    count < 1 ||
    lines < 1 ||
    (vertical ? border.height : border.width) !== count ||
    src.length !== lines * count * 4 ||
    data.length !== width * height * 4
  )
    throw Error('缺少扩图外沿')
  const stride = vertical ? 4 : 4 * width
  const advance = vertical ? 4 * width : 4
  const start = leading ? stride * depth : 0
  const direction = leading ? -stride : stride
  const step = vertical ? 4 : border.width * 4
  const along = vertical ? 4 * border.width : 4
  const edge = leading ? 0 : step * (lines - 1)
  const inward = leading ? step : -step
  const light = (pixels: Uint8ClampedArray, i: number) =>
    0.2126 * pixels[i] + 0.7152 * pixels[i + 1] + 0.0722 * pixels[i + 2]
  const valid = new Uint8Array(count)
  let delta = new Float32Array(3 * count)
  let blurred = new Float32Array(delta.length)
  const slope = new Float32Array(delta.length)
  for (let i = 0, p = start, q = edge; i < count; i++, p += advance, q += along) {
    // Near-opaque decoder rounding must not punch gaps in the seam correction.
    if (src[q + 3] !== 255 || data[p + 3] < 250 || data[p + direction + 3] < 250) continue
    valid[i] = 1
    const inside = lines > 1 && src[q + inward + 3] === 255
    for (let k = 0; k < 3; k++) {
      const n = 3 * i + k
      delta[n] = limit(src[q + k] - data[p + k], -64, 64)
      const outer = data[p + direction + k] - data[p + k]
      const inner = inside ? limit(src[q + k] - src[q + inward + k], -12, 12) : outer
      // Strong opposing gradients usually mean a misregistered edge. Dampen
      // them instead of prolonging a stray highlight into the new scene.
      const trend = outer * inner > 0 ? 0.6 * outer + 0.4 * inner : 0.35 * outer + 0.1 * inner
      slope[n] = limit(src[q + k] + limit(trend, -12, 12) - data[p + direction + k] - delta[n], -24, 24)
    }
  }

  // Compare fine luminance variation along the original and generated
  // borders. A short average and clipped peaks keep a single strong edge
  // from triggering sharpening across an otherwise smooth sky.
  let line = new Float32Array(count)
  let prior = new Float32Array(count)
  for (let i = 1; i < count - 1; i++) {
    if (!valid[i] || !valid[i - 1] || !valid[i + 1]) continue
    const p = start + direction + i * advance
    const q = edge + i * along
    line[i] = Math.min(12, Math.abs(light(src, q) - (light(src, q - along) + light(src, q + along)) / 2))
    prior[i] = Math.min(
      12,
      Math.abs(light(data, p) - (light(data, p - advance) + light(data, p + advance)) / 2),
    )
  }
  const gain = new Float32Array(count)
  for (let i = 0; i < count; i++) {
    let original = 0
    let generated = 0
    for (let j = Math.max(0, i - 4); j <= Math.min(count - 1, i + 4); j++) {
      original += line[j]
      generated += prior[j]
    }
    gain[i] = 0.85 * Math.max(0, (original - 1.15 * generated - 2) / (original + 4))
  }

  // Diffuse the colour residual along the seam as its influence fades.
  // The slope adjustment ends sooner. Read unmodified rows so the detail
  // boost adds only the generated scene's own texture and stays achromatic.
  const fade = (t: number) => (1 - t) ** 2 * (1 + 2 * t)
  for (let row = 1; row <= depth; row++) {
    const weight = fade((row - 1) / Math.max(1, depth - 1))
    const near = fade(Math.min(1, (row - 1) / 4))
    const first = start + row * direction
    for (let i = 0, p = first; i < count; i++, p += advance)
      line[i] = data[p + 3] >= 250 ? light(data, p) : -1
    for (let i = 0, p = first; i < count; i++, p += advance) {
      if (!valid[i]) continue
      let detail = 0
      if (
        gain[i] &&
        row > 1 &&
        row < depth &&
        i > 0 &&
        i + 1 < count &&
        line[i] >= 0 &&
        prior[i] >= 0 &&
        line[i - 1] >= 0 &&
        line[i + 1] >= 0 &&
        data[p + direction + 3] >= 250
      ) {
        const local = (line[i - 1] + line[i + 1] + prior[i] + light(data, p + direction)) / 4
        detail = gain[i] * limit(line[i] - local, -5, 5)
      }
      for (let k = 0; k < 3; k++) {
        const n = 3 * i + k
        const left = valid[i - 1] ? delta[n - 3] : delta[n]
        const right = valid[i + 1] ? delta[n + 3] : delta[n]
        blurred[n] = (left + 2 * delta[n] + right) / 4
        if (line[i] >= 0) data[p + k] += weight * (delta[n] + near * slope[n] + detail)
      }
    }
    ;[delta, blurred] = [blurred, delta]
    ;[line, prior] = [prior, line]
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
      const lines = Math.min(2, size)
      const at = leading ? 0 : size - lines
      const border = original.getImageData(
        vertical ? at : 0,
        vertical ? 0 : at,
        vertical ? lines : w,
        vertical ? h : lines,
      )
      blendStrip(strip, border, vertical, leading)
      // Exclude even the overlap line from the writeback rectangle.
      ctx.putImageData(
        strip,
        px,
        py,
        vertical && !leading ? 1 : 0,
        !vertical && !leading ? 1 : 0,
        vertical ? d : w,
        vertical ? h : d,
      )
    }
}
