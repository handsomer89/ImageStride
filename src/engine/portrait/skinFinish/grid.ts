// Normalized convolution. Filter RGB sums and the valid sample count together,
// then divide. An eyelash, lip or transparent pixel never enters the average.
function box(
  src: Float32Array,
  dst: Float32Array,
  lines: number,
  length: number,
  lineStep: number,
  step: number,
  radius: number,
) {
  const scale = 1 / (2 * radius + 1)
  for (let line = 0; line < lines; line++) {
    let i = line * lineStep - radius * step
    let r = 0,
      g = 0,
      b = 0,
      n = 0
    for (let x = -radius; x < length; x++) {
      if (x + radius < length) {
        const j = i + radius * step
        r += src[j]
        g += src[j + 1]
        b += src[j + 2]
        n += src[j + 3]
      }
      if (x > radius) {
        const j = i - (radius + 1) * step
        r -= src[j]
        g -= src[j + 1]
        b -= src[j + 2]
        n -= src[j + 3]
      }
      if (x >= 0) {
        dst[i] = r * scale
        dst[i + 1] = g * scale
        dst[i + 2] = b * scale
        dst[i + 3] = n * scale
      }
      i += step
    }
  }
}

export function blur(field: Float32Array, scratch: Float32Array, w: number, h: number, radius: number) {
  // Two box passes give a triangular kernel without a radius-dependent inner loop.
  for (let i = 0; i < 2; i++) {
    box(field, scratch, h, w, 4 * w, 4, radius)
    box(scratch, field, w, h, 4, 4 * w, radius)
  }
}

// Bilinear interpolation of one channel. dx and dy are zero at the last
// column and row. A native-resolution grid needs only the centre sample.
export function blend(a: Float32Array, index: number, dx: number, dy: number, u: number, v: number) {
  if (!u && !v) return a[index]
  const y0 = a[index] + u * (a[index + dx] - a[index])
  const y1 = a[index + dy] + u * (a[index + dy + dx] - a[index + dy])
  return y0 + v * (y1 - y0)
}

// Reconstruct only the current scanline. Source pixels and the final detail
// residual always stay at the native rendering resolution, even for large RAWs.
export function expandRow(
  src: Float32Array,
  dst: Float32Array,
  w: number,
  h: number,
  y: number,
  step: number,
) {
  const cy = Math.max(0, (y + 0.5) / step - 0.5)
  const top = Math.floor(cy),
    fy = cy - top
  const off = top * w * 4,
    below = top + 1 < h ? w * 4 : 0
  for (let x = 0; x < dst.length / 4; x++) {
    const cx = Math.max(0, (x + 0.5) / step - 0.5)
    const left = Math.floor(cx),
      fx = cx - left
    const start = off + left * 4,
      right = left + 1 < w ? 4 : 0
    for (let c = 0; c < 4; c++) dst[x * 4 + c] = blend(src, start + c, right, below, fx, fy)
  }
}
