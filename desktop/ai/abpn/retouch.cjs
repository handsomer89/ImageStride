// ModelScope cv_unet_skin_retouching_torch v1.0.4 local repair stages,
// adapted to planar Float32 inputs, a serial tile queue and sparse ROI output.
const EDGE = 768
const TILE = 512
const PAD = 32
const FULL = TILE + 2 * PAD
const N = FULL * FULL
const byte = (x) => Math.max(0, Math.min(255, Math.round((x + 1) * 127.5)))

function standardize(rgba, w, h) {
  const dst = new Float32Array(EDGE * EDGE * 3)
  // Match the upstream align_corners bilinear resize, including the end pixels.
  const sx = (w - 1) / (EDGE - 1),
    sy = (h - 1) / (EDGE - 1)
  for (let y = 0; y < EDGE; y++) {
    const v = y * sy,
      y0 = Math.floor(v),
      dy = v - y0,
      row = y0 * w,
      row2 = Math.min(h - 1, y0 + 1) * w
    for (let x = 0; x < EDGE; x++) {
      const u = x * sx,
        x0 = Math.floor(u),
        x1 = Math.min(w - 1, x0 + 1),
        dx = u - x0
      for (let c = 0; c < 3; c++) {
        const top = rgba[4 * (row + x0) + c] * (1 - dx) + rgba[4 * (row + x1) + c] * dx
        const bottom = rgba[4 * (row2 + x0) + c] * (1 - dx) + rgba[4 * (row2 + x1) + c] * dx
        dst[(c * EDGE + y) * EDGE + x] = (top + (bottom - top) * dy) / 127.5 - 1
      }
    }
  }
  return dst
}

async function retouch({ rgba, width: w, height: h, detect, repair }) {
  const result = new Uint8ClampedArray(rgba)
  const prob = await detect(standardize(rgba, w, h))
  if (prob.length !== EDGE * EDGE || !prob.every(Number.isFinite)) throw Error('祛瑕检测输出无效')
  const mask = new Uint8Array(w * h)
  const alpha = new Float32Array(w * h)
  const cols = Math.ceil(w / TILE),
    rows = Math.ceil(h / TILE)
  const needed = new Set()
  for (let y = 0, i = 0; y < h; y++) {
    const row = Math.floor((y * EDGE) / h) * EDGE
    for (let x = 0; x < w; x++, i++) {
      const p = prob[row + Math.floor((x * EDGE) / w)]
      if (p < 0.35 || !rgba[i * 4 + 3]) continue
      alpha[i] = p >= 0.5 ? 1 : p
      mask[i] = Math.round(alpha[i] * 255)
      needed.add(Math.floor(y / TILE) * cols + Math.floor(x / TILE))
    }
  }
  let tiles = 0
  if (!needed.size) return { rgba: result, mask, tiles }
  const image = new Float32Array(3 * N),
    keep = new Float32Array(N)
  for (let tile = 0; tile < rows * cols; tile++) {
    if (!needed.has(tile)) continue
    const left = (tile % cols) * TILE,
      top = Math.floor(tile / cols) * TILE
    image.fill(0)
    keep.fill(0)
    for (let y = Math.max(0, top - PAD); y < Math.min(h, top + TILE + PAD); y++) {
      for (let x = Math.max(0, left - PAD); x < Math.min(w, left + TILE + PAD); x++) {
        const dst = (y - top + PAD) * FULL + x - left + PAD,
          src = y * w + x
        keep[dst] = 1 - alpha[src]
        for (let c = 0; c < 3; c++) image[dst + c * N] = rgba[src * 4 + c] / 127.5 - 1
      }
    }
    const out = await repair(image, keep)
    if (out.length !== 3 * N) throw Error('祛瑕修补输出无效')
    for (let y = top; y < Math.min(h, top + TILE); y++) {
      for (let x = left; x < Math.min(w, left + TILE); x++) {
        const dst = y * w + x
        if (!mask[dst]) continue
        const i = (y - top + PAD) * FULL + x - left + PAD
        for (let c = 0; c < 3; c++) {
          const value = out[i + c * N]
          if (!Number.isFinite(value)) throw Error('祛瑕修补输出无效')
          result[dst * 4 + c] = byte(value)
        }
      }
    }
    tiles++
  }
  return { rgba: result, mask, tiles }
}
module.exports = { retouch, standardize }
