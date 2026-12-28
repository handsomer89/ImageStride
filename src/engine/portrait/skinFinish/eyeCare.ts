import type { Point } from '../types.ts'
import { EYE, LID, SKIN, brightness, dist, fade, mix, type Face } from './area.ts'
import { sharpenEye } from './eyeDetail.ts'

export type Iris = { center: Point; radius: number; span: number }

function reliable(f: Face, eye: Iris, left: boolean) {
  const { points: p, size, w, h, mask } = f.area
  const { span, radius, center } = eye
  const index = left ? 468 : 473
  if (
    size < 54 ||
    span < 12 ||
    span < size * 0.1 ||
    span > size * 0.34 ||
    radius < 2.15 ||
    radius > span * 0.3
  )
    return false
  const anchors = [
    33,
    133,
    263,
    362,
    5,
    234,
    454,
    index,
    index + 1,
    index + 2,
    index + 3,
    index + 4,
    ...(left ? [159, 145, 160, 144, 158, 153] : [386, 374, 387, 373, 385, 380]),
  ]
  if (
    anchors.some(
      (k) =>
        !p[k] ||
        !((p[k].visibility ?? 1) >= 0.65) ||
        !(p[k].x >= 0 && p[k].x <= w && p[k].y >= 0 && p[k].y <= h),
    )
  )
    return false
  const a = mix(p[33], p[133]),
    b = mix(p[263], p[362]),
    mid = mix(p[234], p[454])
  const across = (p: Point, q: Point) => (p.x - q.x) * f.right.x + (p.y - q.y) * f.right.y
  const vertical = (p: Point, q: Point) => (p.x - q.x) * f.down.x + (p.y - q.y) * f.down.y
  const side = dist(p[33], p[133]) / dist(p[263], p[362])
  if (
    !(side > 0.62 && side < 1.62 && across(b, a) > size * 0.25 && across(b, a) < size * 0.65) ||
    Math.abs(across(p[5], mid)) > size * 0.15 ||
    Math.abs(vertical(a, b)) > size * 0.12
  )
    return false
  const top = p[left ? 159 : 386],
    bottom = p[left ? 145 : 374]
  const opening = vertical(bottom, top)
  if (
    opening < Math.max(2.5, span * 0.14) ||
    opening > span * 0.63 ||
    Math.abs(vertical(center, mix(top, bottom))) > opening * 0.43 ||
    Math.abs(across(center, left ? a : b)) > span * 0.25
  )
    return false
  if (mask[Math.floor(center.y) * w + Math.floor(center.x)] !== EYE) return false
  for (let k = 1; k <= 4; k++) {
    const ratio = dist(center, p[index + k]) / radius
    if (ratio < 0.58 || ratio > 1.45) return false
  }
  return true
}

type Reference = { red: number; green: number; blue: number; dark: number; area: number }
function reference(f: Face, eye: Iris): Reference | undefined {
  const {
    area: a,
    input: { data, width },
  } = f
  const { center, radius } = eye
  const bins = new Uint32Array(5 * 256)
  const extent = radius * 2
  const right = Math.min(a.w, Math.ceil(center.x + extent)),
    bottom = Math.min(a.h, Math.ceil(center.y + extent))
  let core = 0,
    rim = 0,
    outer = 0
  for (let y = Math.max(0, Math.floor(center.y - extent)); y < bottom; y++)
    for (let x = Math.max(0, Math.floor(center.x - extent)); x < right; x++) {
      if (a.mask[y * a.w + x] !== EYE) continue
      const i = ((a.top + y) * width + a.left + x) * 4
      if (data[i + 3] !== 255) continue
      const d = ((x + 0.5 - center.x) ** 2 + (y + 0.5 - center.y) ** 2) / (radius * radius)
      if (d > 4) continue
      const light = Math.round(brightness(data, i))
      if (d <= 1) {
        bins[light]++
        core++
        if (d > 0.24) {
          bins[256 + Math.round(data[i])]++
          bins[512 + Math.round(data[i + 1])]++
          bins[768 + Math.round(data[i + 2])]++
          rim++
        }
      } else if (d >= 1.32) {
        bins[1024 + light]++
        outer++
      }
    }
  if (core < Math.max(10, radius * radius) || rim < Math.max(6, 0.42 * radius * radius) || outer < 4) return
  function quantile(offset: number, n: number) {
    for (let i = 0; i < 256; i++) if ((n -= bins[offset + i]) <= 0) return i
    return 255
  }
  const dark = quantile(0, core * 0.3)
  if (dark > 132 || quantile(1024, outer * 0.62) < dark + 16) return
  return {
    dark,
    area: core,
    red: quantile(256, rim / 2),
    green: quantile(512, rim / 2),
    blue: quantile(768, rim / 2),
  }
}

// A bright pupil reflection must have an abnormal tint relative to this
// iris, a compact connected footprint, and a strong core. A coloured
// contact lens, a catchlight or a broad reflection is insufficient.
const RED = 1,
  GREEN = 2,
  HUE = 3,
  SEED = 4,
  SEEN = 8,
  SELECTED = 16
function correctFlash(f: Face, eye: Iris, ref: Reference, strength: number) {
  const {
    input: { width, data },
    area: a,
    out,
  } = f
  const { center, radius } = eye
  const left = Math.max(0, Math.floor(center.x - radius * 1.24))
  const top = Math.max(0, Math.floor(center.y - radius * 1.24))
  const w = Math.min(a.w, Math.ceil(center.x + radius * 1.24)) - left
  const h = Math.min(a.h, Math.ceil(center.y + radius * 1.24)) - top
  const base = Math.max(ref.red, ref.green, ref.blue)
  const fullArea = Math.PI * radius * radius
  const tags = new Uint8Array(w * h)
  const confidence = new Float32Array(tags.length)
  const coverage = [0, 0, 0]
  let count = 0,
    strong = 0
  for (let y = 0, k = 0; y < h; y++)
    for (let x = 0; x < w; x++, k++) {
      const label = a.mask[(top + y) * a.w + left + x]
      if (label !== EYE && label !== LID && label !== SKIN) continue
      const i = ((a.top + top + y) * width + a.left + left + x) * 4
      if (data[i + 3] !== 255) continue
      const r = data[i],
        g = data[i + 1],
        b = data[i + 2]
      const red = r - Math.max(g, b),
        cyan = g - r - Math.max(0, b - g - 12)
      const warm = red > cyan
      const tint = warm ? red : cyan
      const excess = tint - (warm ? ref.red - Math.max(ref.green, ref.blue) : ref.green - ref.red)
      const peak = Math.max(r, g, b)
      if (tint < 20 || excess < 19 || peak < 70 || peak < base + 21 || brightness(data, i) < ref.dark + 7)
        continue
      if (warm ? Math.abs(g - b) > 0.33 * tint + 8 : b < 0.66 * r - 6) continue
      if (warm ? ref.red - Math.max(ref.green, ref.blue) > 38 : ref.green - ref.red > 26) continue
      const distance = Math.hypot(x + left + 0.5 - center.x, y + top + 0.5 - center.y) / radius
      if (distance > 1.23) continue
      const seed =
        label === EYE && distance <= 0.77 && peak >= 96 && peak >= base + 38 && tint >= 35 && excess >= 33
      if (seed) strong++
      const hue = warm ? RED : GREEN
      if (label === EYE && distance <= 1) coverage[hue]++
      tags[k] = hue | (seed ? SEED : 0)
      confidence[k] =
        fade((1.23 - distance) / 0.18) *
        fade((tint - 18) / 25) *
        fade((excess - 17) / 24) *
        fade((peak - base - 18) / 32)
      count++
    }
  if (!strong) return
  const queue = new Uint32Array(count)
  const spots = [0, 0, 0]
  for (let start = 0; start < tags.length; start++) {
    if (!tags[start] || tags[start] & SEEN) continue
    const hue = tags[start] & HUE
    // Only the same colour inside the visible iris can represent a natural
    // iris tint. Warm skin below the eye must not veto a small cyan glint.
    if (coverage[hue] > Math.max(4, ref.area * 0.32)) continue
    let n = 1,
      hasSeed = false,
      x0 = w,
      x1 = 0,
      y0 = h,
      y1 = 0
    queue[0] = start
    tags[start] |= SEEN
    for (let head = 0; head < n; head++) {
      const k = queue[head],
        x = k % w,
        y = Math.floor(k / w)
      if (tags[k] & SEED) hasSeed = true
      x0 = Math.min(x0, x)
      x1 = Math.max(x1, x)
      y0 = Math.min(y0, y)
      y1 = Math.max(y1, y)
      for (let v = Math.max(0, y - 1); v <= Math.min(h - 1, y + 1); v++)
        for (let u = Math.max(0, x - 1); u <= Math.min(w - 1, x + 1); u++) {
          const next = v * w + u
          if ((tags[next] & (SEEN | HUE)) !== hue) continue
          tags[next] |= SEEN
          queue[n++] = next
        }
    }
    const dx = x1 - x0 + 1,
      dy = y1 - y0 + 1
    if (
      !hasSeed ||
      (n === 1 && radius >= 12) ||
      Math.max(dx, dy) > 3 * Math.min(dx, dy) ||
      Math.max(dx, dy) > Math.max(2, 1.22 * radius)
    )
      continue
    // A camera flash often has a white, sometimes clipped centre and a
    // coloured halo. Its lower fringe may cross the lid. Allow that extra
    // reach only for a component anchored inside the pupil, around a real
    // neutral glint. The white core never enters the correction mask.
    let white = false
    for (let y = y0; y <= y1 && !white; y++)
      for (let x = x0; x <= x1; x++) {
        if (a.mask[(top + y) * a.w + left + x] !== EYE) continue
        const i = ((a.top + top + y) * width + a.left + left + x) * 4
        const lo = Math.min(data[i], data[i + 1], data[i + 2])
        if (data[i + 3] === 255 && lo >= 180 && Math.max(data[i], data[i + 1], data[i + 2]) - lo <= 38) {
          white = true
          break
        }
      }
    if (
      n > Math.max(3, fullArea * (white ? 0.21 : 0.1)) ||
      (!white && Math.max(dx, dy) > Math.max(2, 0.78 * radius)) ||
      n < dx * dy * (white ? 0.17 : 0.35)
    )
      continue
    spots[hue]++
    for (let j = 0; j < n; j++) {
      const k = queue[j],
        x = left + (k % w),
        y = top + Math.floor(k / w)
      if (
        white ||
        (a.mask[y * a.w + x] === EYE && Math.hypot(x + 0.5 - center.x, y + 0.5 - center.y) <= 0.94 * radius)
      )
        tags[k] |= SELECTED
    }
  }
  if (!spots[RED] && !spots[GREEN]) return
  function selected(k: number) {
    return !!(tags[k] & SELECTED) && spots[tags[k] & HUE] <= 2
  }
  if (strength)
    for (let k = 0; k < tags.length; k++) {
      if (!selected(k)) continue
      const x = left + (k % w),
        y = top + Math.floor(k / w)
      const i = ((a.top + y) * width + a.left + x) * 4
      const tone = brightness(out, i)
      // Keep the measured glint at the same luminance. Do not synthesize a
      // pupil or paste the appearance of the other eye onto this one.
      for (let c = 0; c < 3; c++) out[i + c] += strength * confidence[k] * (tone - out[i + c])
    }
  return (x: number, y: number) =>
    x >= left && y >= top && x < left + w && y < top + h && selected((y - top) * w + x - left)
}

export function retouchEye(f: Face, eye: Iris, left: boolean) {
  if (!reliable(f, eye, left)) return
  const ref = reference(f, eye)
  if (!ref) return
  const flash = f.amount('flashReflection'),
    detail = f.amount('browEyeDetail')
  // Derive the same protected set even with correction at zero. Changing
  // either slider cannot move the other slider's sampling boundary.
  const protectedAt = correctFlash(f, eye, ref, flash)
  if (detail) sharpenEye(f, eye, left, detail, protectedAt)
}
