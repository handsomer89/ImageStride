// YuNet 2023mar. The caller owns the ONNX session and its CPU/DirectML policy.
const side = 640
const plane = side * side
const limit = 16
const minimumScore = 0.62

// Fit a source rectangle into a centered black square. Round once and retain both
// actual scale factors so the inverse mapping agrees on odd sizes and panoramas.
function view(x, y, w, h, edge = side) {
  const scale = edge / Math.max(w, h)
  const rw = Math.max(1, Math.round(w * scale))
  const rh = Math.max(1, Math.round(h * scale))
  return { x, y, w, h, rw, rh, left: (side - rw) >> 1, top: (side - rh) >> 1 }
}

function axis(length, count) {
  const starts = new Int32Array(count)
  const ends = new Int32Array(count)
  const fractions = new Float32Array(count)
  for (let i = 0; i < count; i++) {
    const p = Math.max(0, ((i + 0.5) * length) / count - 0.5)
    starts[i] = Math.floor(p)
    ends[i] = Math.min(length - 1, starts[i] + 1)
    fractions[i] = p - starts[i]
  }
  return { starts, ends, fractions }
}

// BGR, CHW, 0..255. Composite transparency on black before interpolating so
// hidden RGB values never generate a candidate in fully transparent regions.
function prepare(input, pixels, width, tile) {
  const { x, y, w, h, rw, rh, top, left } = tile
  if (rw * rh !== plane) input.fill(0)
  // The overlapping 640 px tiles normally map one-to-one to source pixels.
  if (w === rw && h === rh) {
    for (let j = 0; j < rh; j++) {
      let p = ((y + j) * width + x) * 4
      for (let i = 0, k = (top + j) * side + left; i < rw; i++, k++, p += 4) {
        const alpha = pixels[p + 3] / 255
        input[k] = pixels[p + 2] * alpha
        input[k + plane] = pixels[p + 1] * alpha
        input[k + 2 * plane] = pixels[p] * alpha
      }
    }
    return
  }
  const xs = axis(w, rw)
  const ys = axis(h, rh)
  for (let j = 0; j < rh; j++) {
    const row = (y + ys.starts[j]) * width + x
    const next = (y + ys.ends[j]) * width + x
    const ty = ys.fractions[j]
    for (let i = 0, k = (top + j) * side + left; i < rw; i++, k++) {
      const a = (row + xs.starts[i]) * 4,
        b = (row + xs.ends[i]) * 4
      const c = (next + xs.starts[i]) * 4,
        d = (next + xs.ends[i]) * 4
      const tx = xs.fractions[i]
      const wa = ((1 - tx) * (1 - ty) * pixels[a + 3]) / 255
      const wb = (tx * (1 - ty) * pixels[b + 3]) / 255
      const wc = ((1 - tx) * ty * pixels[c + 3]) / 255
      const wd = (tx * ty * pixels[d + 3]) / 255
      for (let channel = 0; channel < 3; channel++) {
        input[(2 - channel) * plane + k] =
          wa * pixels[a + channel] +
          wb * pixels[b + channel] +
          wc * pixels[c + channel] +
          wd * pixels[d + channel]
      }
    }
  }
}

function decode(output, tile, width, height, results) {
  const { x, y, w, h, rw, rh, left, top } = tile
  for (const stride of [8, 16, 32]) {
    const n = side / stride
    const cls = output['cls_' + stride]
    const obj = output['obj_' + stride]
    const box = output['bbox_' + stride]
    if (cls?.length !== n * n || obj?.length !== n * n || box?.length !== 4 * n * n)
      throw new Error('YuNet 输出尺寸不匹配')
    for (let i = 0; i < cls.length; i++) {
      if (!(obj[i] > 0 && cls[i] > 0 && Number.isFinite(obj[i]) && Number.isFinite(cls[i]))) continue
      const score = Math.sqrt(Math.min(1, obj[i]) * Math.min(1, cls[i]))
      if (score < minimumScore) continue
      const k = 4 * i
      const cx = ((((i % n) + box[k]) * stride - left) * w) / rw
      const cy = (((Math.floor(i / n) + box[k + 1]) * stride - top) * h) / rh
      if (!(cx >= 0 && cy >= 0 && cx < w && cy < h)) continue
      const bw = (Math.exp(box[k + 2]) * stride * w) / rw
      const bh = (Math.exp(box[k + 3]) * stride * h) / rh
      const l = cx - bw / 2,
        t = cy - bh / 2,
        r = cx + bw / 2,
        b = cy + bh / 2
      // Drop crops truncated by an inner seam; the overlapping crop or full
      // frame sees that face in context. At a real image edge retain the box.
      if ((x && l < 1) || (y && t < 1) || (x + w < width && r > w - 1) || (y + h < height && b > h - 1))
        continue
      const px = Math.max(l, 0),
        py = Math.max(t, 0)
      const pw = Math.min(r, w) - px,
        ph = Math.min(b, h) - py
      if (!(pw >= 8 && ph >= 8 && pw * ph >= 0.45 * bw * bh)) continue
      results.push({ x: (x + px) / width, y: (y + py) / height, w: pw / width, h: ph / height, score })
    }
  }
}

function overlaps(a, b) {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y)
  return w > 0 && h > 0 && w * h > 0.3 * (a.w * a.h + b.w * b.h - w * h)
}

// At least 18% overlap. Up to three origins per axis within the 1600 px budget.
function origins(length, size) {
  if (length === size) return [0]
  const distance = length - size
  const segments = Math.ceil(distance / (0.82 * size))
  return Array.from({ length: segments + 1 }, (_, i) => Math.round((i * distance) / segments))
}

async function detectFaces({ rgba, width, height, run }) {
  if (
    ![width, height].every((v) => Number.isInteger(v) && v > 0 && v <= 1600) ||
    !(rgba instanceof Uint8ClampedArray || rgba instanceof Uint8Array) ||
    rgba.length !== width * height * 4 ||
    typeof run !== 'function'
  )
    throw new TypeError('YuNet 需要长边不超过 1600 像素的 RGBA 图像和推理函数')
  if (Math.min(width, height) < 12) return []
  const input = new Float32Array(plane * 3)
  const candidates = []
  async function scan(tile) {
    prepare(input, rgba, width, tile)
    decode(await run(input), tile, width, height, candidates)
  }
  await scan(view(0, 0, width, height))
  // Very tight portraits can exceed the detector's range at full scale.
  if (!candidates.length && Math.min(width, height) > Math.max(width, height) * 0.4)
    await scan(view(0, 0, width, height, 320))
  if (Math.max(width, height) > 850) {
    const w = width <= 1.1 * side ? width : side
    const h = height <= 1.1 * side ? height : side
    for (const y of origins(height, h)) for (const x of origins(width, w)) await scan(view(x, y, w, h))
  }
  candidates.sort((a, b) => b.score - a.score)
  const selected = []
  for (const candidate of candidates) {
    if (!selected.some((box) => overlaps(box, candidate))) selected.push(candidate)
    if (selected.length === limit) break
  }
  return selected
}

module.exports = { detectFaces }
