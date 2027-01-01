import { type PortraitData } from './pixels.ts'
import type { Skin } from './types.ts'
import { blend, blur } from './skinFinish/grid.ts'

// Optional starting point for the three existing controls. Keep stored
// settings and the response of each individual slider unchanged.
export const texturePreservingFrequency = { frequency: 30, lowFrequency: 0, highFrequency: 18 } as const

type Area = { w: number; h: number; left: number; top: number; mask: Uint8Array; size: number }
const unit = (n: number) => Math.max(0, Math.min(1, n))
const luma = (r: number, g: number, b: number) => 0.299 * r + 0.587 * g + 0.114 * b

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

export function separateSkin(data: PortraitData, stride: number, area: Area, settings: Partial<Skin>) {
  const master = unit((settings.frequency || 0) / 100)
  const low = 1 - (1 - 0.74 * master) * (1 - 0.88 * unit((settings.lowFrequency || 0) / 100))
  const high = Math.max(-1, Math.min(1, (settings.highFrequency || 0) / 100))
  const gray = 0.92 * unit((settings.neutralGray || 0) / 100) * (1 - 0.75 * low)
  if (!(low || gray || high)) return

  // Three four-channel grids, one optional midtone plane and one byte of
  // coverage per cell. At most 53 * 512² bytes per face.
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
      correction[j] = correction[j + 1] = correction[j + 2] = correction[j + 3] = 0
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

  // Both grids use the same four taps. Sample only the channels needed on
  // covered skin, retaining the Float32 rounding of the reconstructed values.
  const f = Math.fround
  for (let y = 0; y < area.h; y++) {
    const py = Math.max(0, (y + 0.5) / step - 0.5)
    const y0 = Math.floor(py), v = py - y0, dy = y0 + 1 < h ? w * 4 : 0
    let i = ((area.top + y) * stride + area.left) * 4
    for (let x = 0, k = y * area.w; x < area.w; x++, k++, i += 4) {
      if (area.mask[k] !== 1 || data[i + 3] !== 255) continue
      const px = Math.max(0, (x + 0.5) / step - 0.5)
      const x0 = Math.floor(px), u = px - x0, dx = x0 + 1 < w ? 4 : 0
      const j = (y0 * w + x0) * 4
      const coverage = f(blend(correction, j + 3, dx, dy, u, v))
      if (!coverage) continue
      const r = data[i],
        g = data[i + 1],
        b = data[i + 2]
      const dr = r - f(blend(fine, j, dx, dy, u, v)),
        dg = g - f(blend(fine, j + 1, dx, dy, u, v)),
        db = b - f(blend(fine, j + 2, dx, dy, u, v))
      const detail = Math.max(Math.abs(dr), Math.abs(dg), Math.abs(db))
      const lum = luma(r, g, b)
      const guard = unit((40 - detail) / 20) * unit((lum - 6) / 20) * unit((253 - lum) / 24)
      if (!guard) continue
      // Positive gain enhances luminance alone. Negative gain also softens
      // chromatic grain. Zero leaves the fine detail on the original pixel.
      const gain = high * coverage
      const boost = high > 0 ? 0.68 * gain * luma(dr, dg, db) : 0
      const lift = f(blend(correction, j, dx, dy, u, v)) + boost
      if (!low && high >= 0) {
        // Luma-only adjustments share the same headroom in all three channels.
        // Clipping a single channel would shift the colour of a saturated cheek.
        const delta = Math.max(
          -Math.min(r, g, b),
          Math.min(255 - Math.max(r, g, b), guard * lift),
        )
        data[i] += delta
        data[i + 1] += delta
        data[i + 2] += delta
        continue
      }
      const soften = high < 0 ? 0.86 * gain : 0
      data[i] += guard * (lift + soften * dr)
      data[i + 1] += guard * (f(blend(correction, j + 1, dx, dy, u, v)) + boost + soften * dg)
      data[i + 2] += guard * (f(blend(correction, j + 2, dx, dy, u, v)) + boost + soften * db)
    }
  }
}
