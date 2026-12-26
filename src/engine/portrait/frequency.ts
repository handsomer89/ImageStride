import type { Skin } from './types.ts'

// Optional starting point for the three existing controls. Keep stored
// settings and the response of each individual slider unchanged.
export const texturePreservingFrequency = { frequency: 30, lowFrequency: 0, highFrequency: 18 } as const

type Area = { w: number; h: number; left: number; top: number; mask: Uint8Array; size: number }
const unit = (n: number) => Math.max(0, Math.min(1, n))
const luma = (r: number, g: number, b: number) => 0.299 * r + 0.587 * g + 0.114 * b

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

function blur(field: Float32Array, scratch: Float32Array, w: number, h: number, radius: number) {
  // Two box passes give a triangular kernel without a radius-dependent inner loop.
  for (let i = 0; i < 2; i++) {
    box(field, scratch, h, w, 4 * w, 4, radius)
    box(scratch, field, w, h, 4, 4 * w, radius)
  }
}

function feather(grid: Float32Array, w: number, h: number, step: number, radius: number) {
  const d = new Uint8Array(w * h)
  for (let i = 0; i < d.length; i++) {
    if (grid[i * 4 + 3] < step * step) continue
    d[i] = Math.min(radius, 1 + (i % w ? d[i - 1] : 0), 1 + (i >= w ? d[i - w] : 0))
  }
  for (let i = d.length - 1; i >= 0; i--) {
    if (d[i]) d[i] = Math.min(d[i], 1 + (i % w < w - 1 ? d[i + 1] : 0), 1 + (i + w < d.length ? d[i + w] : 0))
  }
  return d
}

// Reconstruct only the current scanline. Source pixels and the final detail
// residual always stay at the native rendering resolution, even for large RAWs.
function expandRow(src: Float32Array, dst: Float32Array, w: number, h: number, y: number, step: number) {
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
    for (let c = 0; c < 4; c++) {
      const a = start + c,
        b = a + below
      const p = src[a] + fx * (src[a + right] - src[a])
      const q = src[b] + fx * (src[b + right] - src[b])
      dst[x * 4 + c] = p + fy * (q - p)
    }
  }
}

export function separateSkin(data: Uint8ClampedArray, stride: number, area: Area, settings: Partial<Skin>) {
  const master = unit((settings.frequency || 0) / 100)
  const low = 1 - (1 - 0.74 * master) * (1 - 0.88 * unit((settings.lowFrequency || 0) / 100))
  const high = Math.max(-1, Math.min(1, (settings.highFrequency || 0) / 100))
  const gray = 0.92 * unit((settings.neutralGray || 0) / 100) * (1 - 0.75 * low)
  if (!(low || gray || high)) return

  // Three four-channel grids, one optional midtone plane and one byte of
  // coverage per cell. At most 53 * 512² bytes plus two rows per face.
  const step = Math.ceil(Math.max(area.w, area.h) / 512)
  const w = Math.ceil(area.w / step),
    h = Math.ceil(area.h / step)
  const size = area.size / step
  const fine = new Float32Array(w * h * 4)
  for (let y = 0; y < area.h; y++) {
    const row = Math.floor(y / step) * w
    let i = ((area.top + y) * stride + area.left) * 4
    for (let x = 0; x < area.w; x++, i += 4) {
      if (area.mask[y * area.w + x] !== 1 || data[i + 3] !== 255) continue
      const j = (row + Math.floor(x / step)) * 4
      fine[j] += data[i]
      fine[j + 1] += data[i + 1]
      fine[j + 2] += data[i + 2]
      fine[j + 3]++
    }
  }
  const ramp = Math.min(64, Math.max(2, Math.round(size * 0.025)))
  const distance = feather(fine, w, h, step, ramp)
  const scratch = new Float32Array(fine.length)
  const narrow = Math.max(1, Math.round(size * 0.004))
  blur(fine, scratch, w, h, narrow)
  const correction = new Float32Array(fine.length)
  const mid = gray ? new Float32Array(w * h) : null
  if (mid) {
    correction.set(fine)
    blur(correction, scratch, w, h, Math.max(narrow + 1, Math.round(size * 0.011)))
    for (let i = 0; i < mid.length; i++) {
      const j = i * 4
      if (distance[i]) mid[i] = luma(correction[j], correction[j + 1], correction[j + 2]) / correction[j + 3]
    }
  }
  if (low || gray) {
    correction.set(fine)
    blur(correction, scratch, w, h, Math.max(3, Math.round(size * 0.037)))
  }
  for (let i = 0; i < distance.length; i++) {
    const j = 4 * i
    if (fine[j + 3] > 0) {
      const d = 1 / fine[j + 3]
      fine[j] *= d
      fine[j + 1] *= d
      fine[j + 2] *= d
    }
    if (!distance[i]) {
      correction.fill(0, j, j + 4)
      continue
    }
    const t = distance[i] / ramp
    const fade = t * t * (3 - 2 * t)
    if (low || gray) {
      const d = 1 / correction[j + 3]
      const r = correction[j] * d,
        g = correction[j + 1] * d,
        b = correction[j + 2] * d
      const dr = r - fine[j],
        dg = g - fine[j + 1],
        db = b - fine[j + 2]
      // A bounded dodge/burn changes all three channels by the same amount.
      // Keep the broad lighting gradient and attenuate contrast across sharp edges.
      const gap = mid ? luma(r, g, b) - mid[i] : 0
      const lift = (gray * gap) / (1 + (gap * gap) / 625)
      const edge = Math.max(Math.abs(dr), Math.abs(dg), Math.abs(db)) / 28
      const amount = fade / (1 + edge * edge * edge * edge)
      correction[j] = (low * dr + lift) * amount
      correction[j + 1] = (low * dg + lift) * amount
      correction[j + 2] = (low * db + lift) * amount
    }
    correction[j + 3] = fade
  }

  const base = step === 1 ? fine : new Float32Array(area.w * 4)
  const offset = step === 1 ? correction : new Float32Array(area.w * 4)
  for (let y = 0; y < area.h; y++) {
    if (step > 1) {
      expandRow(fine, base, w, h, y, step)
      expandRow(correction, offset, w, h, y, step)
    }
    let i = ((area.top + y) * stride + area.left) * 4
    let j = step === 1 ? y * w * 4 : 0
    for (let x = 0; x < area.w; x++, i += 4, j += 4) {
      if (area.mask[y * area.w + x] !== 1 || data[i + 3] !== 255 || !offset[j + 3]) continue
      const r = data[i],
        g = data[i + 1],
        b = data[i + 2]
      const dr = r - base[j],
        dg = g - base[j + 1],
        db = b - base[j + 2]
      const detail = Math.max(Math.abs(dr), Math.abs(dg), Math.abs(db))
      const lum = luma(r, g, b)
      const guard = unit((40 - detail) / 20) * unit((lum - 6) / 20) * unit((253 - lum) / 24)
      if (!guard) continue
      // Positive gain enhances luminance alone. Negative gain also softens
      // chromatic grain. Zero leaves the fine detail on the original pixel.
      const gain = high * offset[j + 3]
      const boost = high > 0 ? 0.68 * gain * luma(dr, dg, db) : 0
      if (!low && high >= 0) {
        // Luma-only adjustments share the same headroom in all three channels.
        // Clipping a single channel would shift the colour of a saturated cheek.
        const delta = Math.max(
          -Math.min(r, g, b),
          Math.min(255 - Math.max(r, g, b), guard * (offset[j] + boost)),
        )
        data[i] += delta
        data[i + 1] += delta
        data[i + 2] += delta
        continue
      }
      const soften = high < 0 ? 0.86 * gain : 0
      data[i] += guard * (offset[j] + boost + soften * dr)
      data[i + 1] += guard * (offset[j + 1] + boost + soften * dg)
      data[i + 2] += guard * (offset[j + 2] + boost + soften * db)
    }
  }
}
