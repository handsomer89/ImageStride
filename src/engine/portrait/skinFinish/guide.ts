import { SKIN, NOSE, dodge, type Face } from './area.ts'

// A skin-only summed-area table. Even on a large RAW frame we allocate
// at most 448² cells per face. Fine detail stays in the full-size input.
const limit = 448
export function skinGuide(face: Face, chroma: boolean) {
  const { input, area } = face
  const step = Math.max(1, Math.ceil(Math.max(area.w, area.h) / limit))
  const w = Math.ceil(area.w / step),
    h = Math.ceil(area.h / step)
  const n = w * h
  const stride = w + 1
  const length = stride * (h + 1)
  const count = new Float64Array(length)
  const light = new Float64Array(length)
  const red = chroma ? new Float64Array(length) : undefined
  const blue = chroma ? new Float64Array(length) : undefined
  const valid = new Uint8Array(n)
  for (let y = 0; y < area.h; y++) {
    const row = Math.floor(y / step) * stride
    let i = 4 * ((area.top + y) * input.width + area.left)
    for (let x = 0, k = y * area.w; x < area.w; x++, k++, i += 4) {
      if ((area.mask[k] !== SKIN && area.mask[k] !== NOSE) || input.data[i + 3] !== 255) continue
      const r = input.data[i],
        g = input.data[i + 1],
        b = input.data[i + 2]
      const l = 0.299 * r + 0.587 * g + 0.114 * b
      // Ignore saturated makeup, blue shadows, deep black hair and hard
      // occlusions. Warmth is a guard, never a target skin colour.
      if (l < 24 || r - g > 104 || g - b > 98 || g - r > 28 || b - r > 42) continue
      const idx = row + Math.floor(x / step) + stride + 1
      count[idx]++
      light[idx] += l
      if (red && blue) {
        red[idx] += r
        blue[idx] += b
      }
    }
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) valid[y * w + x] = +(count[(y + 1) * stride + x + 1] > 0)
  }
  for (const plane of [count, light, red, blue]) {
    if (!plane) continue
    for (let y = 1; y <= h; y++) {
      let sum = 0
      for (let j = y * stride + 1, end = j + w; j < end; j++) {
        sum += plane[j]
        plane[j] = sum + plane[j - stride]
      }
    }
  }

  function mean(x: number, y: number, r: number, plane = light) {
    x = Math.round(x)
    y = Math.round(y)
    if (x < 0 || y < 0 || x >= w || y >= h || !valid[y * w + x]) return -1
    const x0 = Math.max(0, x - r),
      x1 = Math.min(w, x + r + 1)
    const y0 = Math.max(0, y - r),
      y1 = Math.min(h, y + r + 1)
    const a = y0 * stride + x0,
      b = y0 * stride + x1,
      c = y1 * stride + x0,
      d = y1 * stride + x1
    const mass = count[a] + count[d] - count[b] - count[c]
    if (mass < 0.4 * (x1 - x0) * (y1 - y0) * step * step) return -1
    return (plane[a] + plane[d] - plane[b] - plane[c]) / mass
  }

  const lift = new Float32Array(n)
  const dr = chroma ? new Float32Array(n) : undefined
  const db = chroma ? new Float32Array(n) : undefined
  return { w, h, step, size: area.size / step, mean, red, blue, lift, dr, db, valid }
}

export type Guide = ReturnType<typeof skinGuide>
function blend(a: Float32Array, index: number, dx: number, dy: number, u: number, v: number) {
  const y0 = a[index] + u * (a[index + dx] - a[index])
  const y1 = a[index + dy] + u * (a[index + dy + dx] - a[index + dy])
  return y0 + v * (y1 - y0)
}

export function applyGuide(face: Face, guide: Guide) {
  const { input, out, area } = face
  const { w, h, step, lift, dr, db } = guide
  for (let y = 0; y < area.h; y++) {
    const py = Math.max(0, (y + 0.5) / step - 0.5),
      y0 = Math.floor(py)
    const row = y0 * w,
      dy = y0 + 1 < h ? w : 0,
      v = py - y0
    let i = 4 * ((area.top + y) * input.width + area.left)
    for (let x = 0, k = y * area.w; x < area.w; x++, k++, i += 4) {
      if ((area.mask[k] !== SKIN && area.mask[k] !== NOSE) || input.data[i + 3] !== 255) continue
      const px = Math.max(0, (x + 0.5) / step - 0.5),
        x0 = Math.floor(px),
        u = px - x0
      const j = row + x0,
        dx = x0 + 1 < w ? 1 : 0
      const delta = step === 1 ? lift[j] : blend(lift, j, dx, dy, u, v)
      if (Math.abs(delta) < 0.26) continue
      const r = input.data[i],
        g = input.data[i + 1],
        b = input.data[i + 2]
      if (r < 30 || r - g > 104 || g - b > 98 || g - r > 28 || b - r > 42) continue
      // Recheck full-size luminance to protect tiny dark marks and bright
      // filaments that disappear in the reduced grid.
      const base = guide.mean(x0, y0, 0)
      if (base < 0) continue
      const diff = Math.abs(0.299 * r + 0.587 * g + 0.114 * b - base)
      const weight = Math.min(1, (39 - diff) / 19)
      if (weight <= 0) continue
      dodge(out, i, Math.max(-56, Math.min(24, delta)) * weight)
      if (dr && db) {
        const red = (step === 1 ? dr[j] : blend(dr, j, dx, dy, u, v)) * weight
        const blue = (step === 1 ? db[j] : blend(db, j, dx, dy, u, v)) * weight
        out[i] += red
        out[i + 1] -= (0.299 * red + 0.114 * blue) / 0.587
        out[i + 2] += blue
      }
    }
  }
}
