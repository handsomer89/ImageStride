// The DRUNet statistic is an integer histogram bin. Compute exactly the
// same sample positions from a full typed array or short canvas bands. No
// sampled pixels, regional estimates or floating point IPC values persist.
export function noiseBin(width, height, read) {
  if (width < 3 || height < 3) return 0
  const stride = 4 * width
  const step = Math.max(1, Math.ceil(Math.sqrt((width * height) / 65536)) | 1)
  // For widely spaced rows read only the three rows the kernel touches.
  // Smaller pictures amortize the canvas call in bands of about 128 KiB.
  const band = step >= 7 ? 3 : Math.max(3, Math.floor(131072 / stride))
  const hist = new Uint32Array(2041)
  let n = 0,
    start = 0,
    stop = 0,
    rgba
  for (let y = 1; y < height - 1; y += step) {
    if (y + 1 >= stop) {
      start = y - 1
      stop = Math.min(height, start + band)
      rgba = read(start, stop - start)
      if (rgba.length !== (stop - start) * stride) throw new RangeError('降噪采样尺寸错误')
    }
    for (let x = 1 + ((y * 13) % step); x < width - 1; x += step) {
      const i = (y - start) * stride + x * 4
      let transparent = false
      for (let d = -stride; d <= stride; d += stride)
        if (rgba[i + d - 1] !== 255 || rgba[i + d + 3] !== 255 || rgba[i + d + 7] !== 255) transparent = true
      if (transparent) continue
      for (let c = 0; c < 3; c++) {
        const j = i + c
        if (rgba[j] < 5 || rgba[j] > 250) continue
        const high =
          4 * rgba[j] -
          2 * (rgba[j - 4] + rgba[j + 4] + rgba[j - stride] + rgba[j + stride]) +
          rgba[j - stride - 4] +
          rgba[j - stride + 4] +
          rgba[j + stride - 4] +
          rgba[j + stride + 4]
        hist[Math.abs(high)]++
        n++
      }
    }
  }
  if (n < 24) return 0
  let count = 0
  for (let value = 0; value < hist.length; value++) {
    count += hist[value]
    if (count * 2 >= n) return value
  }
  return 0
}

// Robust MAD estimate of [1,-2,1]^T × [1,-2,1]. The response to a planar
// gradient is zero. For white Gaussian noise its standard deviation is 6σ.
export const estimateFromBin = (bin) => bin / (6 * 0.67448975)
