import type { Point } from '../types.ts'
import { clamp, direction, dist, fade, mix, offset, type Face } from './area.ts'
import { applyGuide, skinGuide, type Guide } from './guide.ts'

// A sun/shadow boundary can be far brighter than the square neighbourhood,
// but lacks darker skin on opposing sides. Require a genuine local peak in
// at least one direction so bright skin beside a shadow never gets a stripe.
function peakSupport(g: Guide, x: number, y: number, wide: number, excess: number) {
  const r = Math.max(1, Math.round(wide * 0.15))
  const center = g.mean(x, y, r)
  if (center < 0) return 0
  const d = Math.max(3, Math.round(wide * 0.79))
  const diagonal = Math.round(d * Math.SQRT1_2)
  function pair(dx: number, dy: number) {
    const a = g.mean(x + dx, y + dy, r)
    const b = g.mean(x - dx, y - dy, r)
    return a < 0 || b < 0 ? 0 : center - Math.max(a, b)
  }
  const peak = Math.max(pair(d, 0), pair(0, d), pair(diagonal, diagonal), pair(-diagonal, diagonal))
  return fade((peak - 2) / Math.max(4, 0.42 * excess))
}

// Local specular colour drifts toward neutral as an extra white component
// is added. Use adjacent skin to estimate only the lost chroma and excess
// luminance, retaining the difference between the lit and shadowed cheeks.
function reduceShine(g: Guide, amount: number) {
  const { red, blue, dr, db, mean, size } = g
  if (!red || !blue || !dr || !db) return
  const fine = Math.round(size * 0.003)
  const wide = Math.max(4, Math.round(size * 0.091))
  for (let y = 0, j = 0; y < g.h; y++)
    for (let x = 0; x < g.w; x++, j++) {
      if (!g.valid[j]) continue
      const l = mean(x, y, fine)
      const ref = mean(x, y, wide)
      const excess = l - ref
      if (l < 50 || ref < 26 || excess <= 4) continue
      const r = mean(x, y, fine, red),
        b = mean(x, y, fine, blue)
      const rr = mean(x, y, wide, red),
        bb = mean(x, y, wide, blue)
      const chromaLoss = rr - bb - (r - b)
      const neutral = fade((chromaLoss + excess * 0.3 + 2) / 16)
      if (!neutral) continue
      const strength =
        amount * neutral * fade((excess - 4) / 19) * fade((l - 50) / 65) * peakSupport(g, x, y, wide, excess)
      if (strength === 0) continue
      g.lift[j] -= strength * Math.min(56, excess * 0.77)
      // Return toward the measured local skin hue, preserving the direction
      // of the chroma vector even if one channel would exceed the limit.
      const tr = rr - ref - (r - l),
        tb = bb - ref - (b - l)
      const tg = -(0.299 * tr + 0.114 * tb) / 0.587
      const range = Math.max(27, Math.abs(tr), Math.abs(tg), Math.abs(tb))
      const rebound = (0.63 * strength * fade(chromaLoss / 15) * 27) / range
      dr[j] = rebound * tr
      db[j] = rebound * tb
    }
}

// A crease is a local valley flanked by brighter skin. Check both sides
// across the line and two nearby points along it. This keeps moles, strong
// cast shadows and isolated pores from being painted over as wrinkles.
function band(
  g: Guide,
  center: Point,
  axis: Point,
  along: number,
  across: number,
  depth: number,
  strength: number,
  soft = false,
) {
  if (!strength || !(along > 0 && across > 0) || !Number.isFinite(axis.x + axis.y)) return
  const { step, size, mean } = g
  const cx = center.x / step - 0.5,
    cy = center.y / step - 0.5
  const ux = axis.x,
    uy = axis.y
  const ax = along / step,
    ay = across / step,
    r = Math.max(ax, ay)
  const stopX = Math.min(g.w, Math.ceil(cx + r)),
    stopY = Math.min(g.h, Math.ceil(cy + r))
  const radius = Math.max(0, Math.round(size * (soft ? 0.009 : depth < 0.016 ? 0.0018 : 0.0035)))
  const d = Math.max(2, radius * 2 + 1, size * depth)
  const nx = -uy * d,
    ny = ux * d
  const sx = ux * d * 0.66,
    sy = uy * d * 0.66
  for (let y = Math.max(0, Math.floor(cy - r)); y < stopY; y++) {
    for (let x = Math.max(0, Math.floor(cx - r)); x < stopX; x++) {
      const j = y * g.w + x
      if (!g.valid[j]) continue
      const dx = x - cx,
        dy = y - cy
      const a = (ux * dx + uy * dy) / ax,
        b = (uy * dx - ux * dy) / ay
      const extent = 1 - a * a - b * b
      if (extent <= 0) continue
      const m = mean(x, y, radius)
      if (m < 32 || m > 244) continue
      const low = mean(x - nx, y - ny, radius)
      const high = mean(x + nx, y + ny, radius)
      if (low < 0 || high < 0) continue
      const gap = (low + high) * 0.5 - m
      const abs = Math.abs(gap)
      if (abs < 1 || abs >= 52 || (!soft && gap < 0)) continue
      const edge = Math.abs(high - low)
      const twoSides = clamp((abs - (soft ? 0.32 : 0.5) * edge) / 4)
      if (!twoSides) continue
      const nearA = mean(x - sx, y - sy, radius),
        nearB = mean(x + sx, y + sy, radius)
      if (nearA < 0 || nearB < 0) continue
      const continuity = fade((abs - Math.abs((nearA + nearB) * 0.5 - m) + 0.8) / (0.42 * abs + 1))
      const weight =
        fade(extent * 1.55) * twoSides * continuity * fade((52 - abs) / 19) * fade((56 - edge) / 33)
      const gain = gap < 0 ? 0.43 : 0.81
      g.lift[j] += strength * weight * gain * Math.min(26, gap)
    }
  }
}

function lines(f: Face, g: Guide) {
  const {
    amount,
    right,
    down,
    area: { points: p, size: s },
  } = f
  const brows = mix(p[107], p[336])
  const forehead = mix(mix(p[105], p[334]), p[10], 0.46)
  band(g, forehead, right, s * 0.34, s * 0.155, 0.021, amount('foreheadLines'))
  band(g, offset(brows, down, -s * 0.033), down, s * 0.13, s * 0.072, 0.019, amount('browLines'))
  for (const left of [true, false]) {
    const outer = p[left ? 33 : 263],
      inner = p[left ? 133 : 362]
    const lid = p[left ? 145 : 374]
    const span = dist(outer, inner)
    if (span >= 6 && span < s * 0.45) {
      const axis = direction(inner, outer)
      const scale = clamp(span / (0.17 * s))
      const bag = offset(lid, down, s * 0.068)
      band(g, bag, axis, span * 0.76, s * 0.072, 0.039, amount('eyeBags') * scale, true)
      const crow = offset(offset(outer, axis, span * 0.32), down, s * 0.025)
      band(g, crow, axis, span * 0.58, s * 0.108, 0.018, amount('eyeLines') * scale)
    }

    // Follow each nasolabial fold independently from the wing of the
    // nose past the corner of the mouth. Reject foreshortened sides.
    const nose = p[left ? 98 : 327],
      mouth = p[left ? 61 : 291]
    const d = dist(nose, mouth)
    const amountLeft = amount('smileLines')
    const gain = left ? amountLeft : amount('smileLinesRight')
    if (!gain || d < 0.075 * s || d > s * 0.55) continue
    const corner = offset(mouth, right, (left ? -1 : 1) * s * 0.045)
    const end = offset(corner, down, s * 0.046)
    const center = offset(mix(nose, end, 0.54), right, (left ? -1 : 1) * s * 0.014)
    band(g, center, direction(nose, end), d * 0.89, s * 0.087, 0.036, gain)
    // The crease curves downward near the lip corner. A shorter horizontal
    // sample stays outside the mouth's exclusion margin.
    band(g, corner, down, s * 0.1, s * 0.059, 0.012, gain * 0.9)
  }
}

export function softenRelief(f: Face) {
  if (f.area.size < 36) return
  const amount = f.amount
  const shine = amount('oilControl')
  const creases =
    amount('foreheadLines') ||
    amount('browLines') ||
    amount('eyeBags') ||
    amount('eyeLines') ||
    amount('smileLines') ||
    amount('smileLinesRight')
  if (!(shine || creases)) return
  const guide = skinGuide(f, !!shine)
  if (shine) reduceShine(guide, shine)
  if (creases) lines(f, guide)
  applyGuide(f, guide)
}
