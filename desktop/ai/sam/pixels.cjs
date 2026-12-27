// Hiera Small uses a stretched RGB input. Pixel centres in the returned mask
// must land on the original (non-square) canvas, with no letterbox offset.
function axis(size, target) {
  const a = new Int32Array(target)
  const b = new Int32Array(target)
  const t = new Float32Array(target)
  for (let i = 0; i < target; i++) {
    const x = Math.max(0, Math.min(size - 1, ((i + 0.5) * size) / target - 0.5))
    a[i] = Math.floor(x)
    b[i] = Math.min(size - 1, a[i] + 1)
    t[i] = x - a[i]
  }
  return { a, b, t }
}

function imageInput(rgba, width, height) {
  const size = 1024
  const n = size * size
  const out = new Float32Array(3 * n)
  const col = axis(width, size)
  const row = axis(height, size)
  const mean = [0.485, 0.456, 0.406]
  const std = [0.229, 0.224, 0.225]
  for (let c = 0; c < 3; c++) {
    const scale = 1 / (255 * std[c])
    const bias = mean[c] / std[c]
    let i = n * c
    for (let y = 0; y < size; y++) {
      const first = row.a[y] * width * 4 + c
      const next = row.b[y] * width * 4 + c
      const dy = row.t[y]
      for (let x = 0; x < size; x++) {
        const left = col.a[x] * 4
        const right = col.b[x] * 4
        const dx = col.t[x]
        const a = rgba[first + left] * (1 - dx) + rgba[first + right] * dx
        const b = rgba[next + left] * (1 - dx) + rgba[next + right] * dx
        out[i++] = (a + (b - a) * dy) * scale - bias
      }
    }
  }
  return out
}

function pointInput(points) {
  const coords = new Float32Array(2 * points.length)
  const labels = new Float32Array(points.length)
  for (const [i, p] of points.entries()) {
    coords[i * 2] = Math.min(1023, p.x * 1024)
    coords[i * 2 + 1] = Math.min(1023, p.y * 1024)
    labels[i] = p.positive ? 1 : 0
  }
  return { coords, labels }
}

// Interpolate logits, not binary pixels. Approximate subpixel coverage from
// the local slope of the zero-level contour over one destination pixel.
function coverage(logits, rgba, width, height) {
  const size = 256
  const col = axis(size, width)
  const row = axis(size, height)
  const mask = new Uint8Array(width * height)
  for (let y = 0, i = 0; y < height; y++) {
    const first = row.a[y] * size
    const next = row.b[y] * size
    const dy = row.t[y]
    for (let x = 0; x < width; x++, i++) {
      const left = col.a[x]
      const right = col.b[x]
      const dx = col.t[x]
      const a = logits[first + left]
      const b = logits[first + right]
      const c = logits[next + left]
      const d = logits[next + right]
      if (a <= 0 && b <= 0 && c <= 0 && d <= 0) continue
      const opacity = rgba[i * 4 + 3]
      if (a > 0 && b > 0 && c > 0 && d > 0) {
        mask[i] = opacity
        continue
      }
      const top = a + (b - a) * dx
      const bottom = c + (d - c) * dx
      const slopeX = (b - a) * (1 - dy) + (d - c) * dy
      const span = Math.max(0.25, size * (Math.abs(slopeX) / width + Math.abs(bottom - top) / height))
      const level = top + (bottom - top) * dy
      const alpha = Math.max(0, Math.min(1, 0.5 + level / span))
      // Match the model's strict > 0 decision on fully opaque images.
      mask[i] = alpha === 0.5 ? Math.floor(opacity * alpha) : Math.round(opacity * alpha)
    }
  }
  return mask
}
module.exports = { imageInput, pointInput, coverage }
