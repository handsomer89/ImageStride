import { limit, type Size } from './geometry.ts'

// Store only signed colour changes, never a generated detail or a copy
// of the photograph. At most 20 × 20 RGB triplets per light field.
export type LightingMap = Size & { delta: Float32Array }

const range = 96
const bins = 2 * range + 1

// Discard the two outer fifths. A shifted eyelash, catchlight or seam should
// not determine the light in an otherwise consistent neighbourhood.
function trimmed(hist: Uint32Array, channel: number, count: number) {
  const low = Math.floor(count / 5)
  const high = count - low
  let seen = 0
  let sum = 0
  for (let i = 0; i < bins && seen < high; i++) {
    const next = seen + hist[channel * bins + i]
    if (next > low) sum += (Math.min(next, high) - Math.max(seen, low)) * (i - range)
    seen = next
  }
  return sum / (high - low)
}

export function estimateLighting(
  source: Uint8Array,
  generated: Uint8ClampedArray,
  { width, height }: Size,
): LightingMap | undefined {
  if (
    ![width, height].every((n) => Number.isSafeInteger(n) && n > 0) ||
    source.length !== width * height * 4 ||
    generated.length !== source.length
  )
    return
  const step = Math.max(8, Math.max(width, height) / 20)
  const cols = Math.max(1, Math.round(width / step))
  const rows = Math.max(1, Math.round(height / step))
  const cells = new Float32Array(cols * rows * 4)
  const hist = new Uint32Array(3 * bins)
  let visible = 0
  let valid = 0
  // Accumulate luminance correlation before rejecting local mismatches.
  let src = 0,
    dst = 0,
    src2 = 0,
    dst2 = 0,
    cross = 0
  for (let y = 0; y < rows; y++) {
    const top = Math.round((y * height) / rows)
    const bottom = Math.round(((y + 1) * height) / rows)
    for (let x = 0; x < cols; x++) {
      const left = Math.round((x * width) / cols)
      const right = Math.round(((x + 1) * width) / cols)
      hist.fill(0)
      let count = 0
      for (let v = top; v < bottom; v++) {
        for (let u = left, p = 4 * (v * width + left); u < right; u++, p += 4) {
          if (source[p + 3] < 128 || generated[p + 3] < 128) continue
          const s = (source[p] + 2 * source[p + 1] + source[p + 2]) / 4
          const g = (generated[p] + 2 * generated[p + 1] + generated[p + 2]) / 4
          visible++
          src += s
          dst += g
          src2 += s * s
          dst2 += g * g
          cross += s * g
          const r = generated[p] - source[p]
          const green = generated[p + 1] - source[p + 1]
          const blue = generated[p + 2] - source[p + 2]
          const lo = Math.min(r, green, blue)
          const hi = Math.max(r, green, blue)
          if (lo < -range || hi > range || hi - lo > 64 || g < 3 || g > 252) continue
          hist[r + range]++
          hist[bins + green + range]++
          hist[2 * bins + blue + range]++
          count++
        }
      }
      if (!count) continue
      valid += count
      const i = 4 * (y * cols + x)
      const rgb = [trimmed(hist, 0, count), trimmed(hist, 1, count), trimmed(hist, 2, count)]
      const luma = (rgb[0] + 2 * rgb[1] + rgb[2]) / 4
      // Trust well-supported cells. Bound colour casts more tightly than
      // overall light changes so retouched skin cannot recolour a face.
      const weight = (count / ((right - left) * (bottom - top))) ** 2
      for (let c = 0; c < 3; c++)
        cells[i + c] = weight * (limit(luma, -52, 52) + limit(rgb[c] - luma, -16, 16))
      cells[i + 3] = weight
    }
  }
  if (visible < width * height * 0.5 || valid < visible * 0.55) return
  // Reject an unrelated or flattened scene. An originally flat wall has no
  // useful structure to compare, but can still receive a gradient of light.
  const variance = src2 * visible - src * src
  const spread = Math.max(dst2 * visible - dst * dst, (4 * visible) ** 2)
  const covariance = cross * visible - src * dst
  if (variance > (14 * visible) ** 2 && covariance < 0.25 * Math.sqrt(variance * spread)) return

  const delta = new Float32Array(cols * rows * 3)
  const kernel = [1, 4, 6, 4, 1]
  for (let y = 0, p = 0; y < rows; y++)
    for (let x = 0; x < cols; x++, p += 3) {
      let mass = 0
      for (let v = Math.max(0, y - 2); v <= Math.min(rows - 1, y + 2); v++)
        for (let u = Math.max(0, x - 2); u <= Math.min(cols - 1, x + 2); u++) {
          const k = kernel[u - x + 2] * kernel[v - y + 2]
          const i = 4 * (v * cols + u)
          mass += k * cells[i + 3]
          for (let c = 0; c < 3; c++) delta[p + c] += k * cells[i + c]
        }
      // Fade to the original where only isolated correspondences remain.
      for (let c = 0; c < 3; c++) delta[p + c] /= Math.max(32, mass)
    }
  return { width: cols, height: rows, delta }
}

export function applyLighting(
  { data, width, height }: ImageData,
  map: LightingMap,
  frame: Size,
  left: number,
  top: number,
  strength: number,
) {
  if (!(strength > 0)) return
  const amount = Math.min(100, strength) / 100
  const stride = map.width * 3
  const row = new Float32Array(stride)
  const offset = new Uint8Array(width)
  const fraction = new Float32Array(width)
  // Pixel centres are relative to the entire frame, never the strip.
  for (let x = 0; x < width; x++) {
    const u = limit(((left + x + 0.5) * map.width) / frame.width - 0.5, 0, map.width - 1)
    offset[x] = 3 * Math.floor(u)
    fraction[x] = u - Math.floor(u)
  }
  for (let y = 0, p = 0; y < height; y++) {
    const v = limit(((top + y + 0.5) * map.height) / frame.height - 0.5, 0, map.height - 1)
    const first = Math.floor(v) * stride
    const next = Math.min(first + stride, map.delta.length - stride)
    const t = v - Math.floor(v)
    for (let i = 0; i < stride; i++)
      row[i] = amount * ((1 - t) * map.delta[first + i] + t * map.delta[next + i])
    for (let x = 0; x < width; x++, p += 4) {
      if (!data[p + 3]) continue
      const i = offset[x]
      const j = Math.min(i + 3, stride - 3)
      // Roll off in the first and last 32 tones and preserve channel headroom.
      const luma = data[p] + 2 * data[p + 1] + data[p + 2]
      const gain = Math.min(128, luma, 1020 - luma) / 128
      for (let c = 0; c < 3; c++) {
        const value = data[p + c]
        const d = gain * (row[i + c] + fraction[x] * (row[j + c] - row[i + c]))
        data[p + c] = value + limit(d, -value * 0.75, (255 - value) * 0.75)
      }
    }
  }
}
