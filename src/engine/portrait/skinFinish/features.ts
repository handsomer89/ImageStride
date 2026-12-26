import { retouchEye, type Iris } from './eyeCare.ts'
import {
  SKIN,
  EYE,
  TEETH,
  LIP,
  BROW,
  edgeWeight,
  fade,
  brightness,
  dist,
  mix,
  dodge,
  sample,
  type Face,
} from './area.ts'

function iris(f: Face, left: boolean): Iris | undefined {
  const { points: p, size } = f.area
  const index = left ? 468 : 473
  const center = p[index]
  if (!center || !p[index + 1] || !p[index + 2] || !p[index + 3] || !p[index + 4]) return
  const a = p[left ? 33 : 263],
    b = p[left ? 133 : 362]
  const span = dist(a, b)
  const upper = p[left ? 159 : 386],
    lower = p[left ? 145 : 374]
  const opening = Math.abs((a.x - b.x) * (upper.y - lower.y) - (a.y - b.y) * (upper.x - lower.x)) / span
  const radius = (dist(p[index + 1], p[index + 3]) + dist(p[index + 2], p[index + 4])) * 0.25
  if (
    !(
      span >= 8 &&
      span < size * 0.45 &&
      opening >= Math.max(2, span * 0.095) &&
      radius >= Math.max(1.4, span * 0.09) &&
      radius <= 0.35 * span &&
      dist(center, mix(a, b)) < span * 0.43 &&
      dist(center, mix(upper, lower)) < span * 0.44
    )
  )
    return
  return { center, radius, span }
}

function eyes(f: Face) {
  const white = f.amount('sclera'),
    light = f.amount('irisLight'),
    glint = f.amount('catchlight')
  if (!(white || light || glint)) return
  const { area: a, input, out } = f
  for (const left of [true, false]) {
    const eye = iris(f, left)
    if (!eye) continue
    const {
      center: { x: cx, y: cy },
      radius,
      span,
    } = eye
    const r = span * 0.94
    const edge = Math.max(1, Math.round(span * 0.025))
    const dy = Math.max(1, Math.round(radius * 0.26))
    const stopX = Math.min(a.w, Math.ceil(cx + r)),
      stopY = Math.min(a.h, Math.ceil(cy + r))
    for (let y = Math.max(0, Math.floor(cy - r)); y < stopY; y++) {
      for (let x = Math.max(0, Math.floor(cx - r)); x < stopX; x++) {
        const k = y * a.w + x
        if (a.mask[k] !== EYE) continue
        const i = 4 * ((a.top + y) * input.width + a.left + x)
        if (input.data[i + 3] !== 255) continue
        const l = brightness(input.data, i)
        const d = Math.hypot(x + 0.5 - cx, y + 0.5 - cy) / radius
        const fadeEdge = edgeWeight(a, x, y, k, EYE, edge)
        if (d > 1) {
          if (!white || l < 55) continue
          const r = input.data[i],
            g = input.data[i + 1],
            b = input.data[i + 2]
          const neutral = fade((56 - (Math.max(r, g, b) - Math.min(r, g, b))) / 36)
          const t = white * fadeEdge * neutral * fade((l - 55) / 57) * fade((d - 1) / 0.25)
          const lift = t * Math.min(20, (255 - l) * 0.41)
          out[i] += lift + 0.73 * t * (l - r)
          out[i + 1] += lift + 0.73 * t * (l - g)
          out[i + 2] += lift + 0.73 * t * (l - b)
        } else if (light || glint) {
          // Lift the iris annulus only. The pupil and limbus retain their
          // contrast, and a new catchlight is never drawn on a featureless eye.
          const rim = fade((1 - d) / 0.24) * fadeEdge
          const irisLift = light * fade((d - 0.3) / 0.24) * fade((l - 17) / 30) * fade((179 - l) / 62) * 25
          let sparkle = 0
          if (glint && l > 58 && l < 255 && d < 0.87) {
            const u = sample(f, x - dy, y, EYE),
              v = sample(f, x + dy, y, EYE)
            const j = sample(f, x, y - dy, EYE),
              k = sample(f, x, y + dy, EYE)
            if (Math.min(u, v, j, k) >= 0) {
              const contrast = l - 0.25 * (u + v + j + k)
              sparkle = glint * fade((contrast - 7) / 24) * Math.min(49, (255 - l) * 0.69)
            }
          }
          dodge(out, i, rim * (irisLift + sparkle))
        }
      }
    }
  }
}

function mouth(f: Face) {
  const tone = f.amount('toothTone'),
    detail = f.amount('toothDetail')
  const lip = f.amount('lipColor'),
    gloss = f.amount('lipGloss'),
    lines = f.amount('lipLines')
  if (!(tone || detail || lip || gloss || lines)) return
  const {
    area: a,
    input: { data, width },
    out,
    right,
  } = f
  const p = a.points
  if (!p[13] || !p[14]) return
  const span = dist(p[61], p[291])
  if (!(span >= 8 && span < a.size * 0.78)) return
  const open = dist(p[13], p[14]) > Math.max(1.5, span * 0.043)
  const edge = Math.max(1, Math.round(span * 0.012))
  const step = Math.max(1.5, span * 0.043)
  const dx = right.x * step,
    dy = right.y * step
  for (let k = 0; k < a.mask.length; k++) {
    const label = a.mask[k]
    if (label !== LIP && label !== TEETH) continue
    const x = k % a.w,
      y = Math.floor(k / a.w)
    const i = 4 * ((a.top + y) * width + a.left + x)
    if (data[i + 3] !== 255) continue
    const r = data[i],
      g = data[i + 1],
      b = data[i + 2],
      l = brightness(data, i)
    const border = edgeWeight(a, x, y, k, label, edge)
    if (label === TEETH) {
      if (!open || !(tone || detail) || !border) continue
      // Yellow enamel has similar red and green. A large red component
      // indicates gum or tongue. Preserve gaps and specular reflections.
      const enamel =
        border *
        fade((l - 92) / 58) *
        fade((42 - Math.abs(r - g)) / 22) *
        fade((94 - Math.abs(g - b)) / 35) *
        fade((252 - l) / 27)
      if (!enamel) continue
      if (tone) {
        const yellow = Math.max(0, (r + g) * 0.5 - b)
        const t = enamel * tone * fade(yellow / 14) * 0.87
        // The existing whitening slider may have already removed most
        // of this colour cast. Correct the residual, never invert it.
        const current = brightness(out, i)
        out[i] += t * (current - out[i])
        out[i + 1] += t * (current - out[i + 1])
        out[i + 2] += t * (current - out[i + 2])
      }
      if (detail) {
        const u = sample(f, x - edge, y, TEETH),
          v = sample(f, x + edge, y, TEETH)
        const j = sample(f, x, y - edge, TEETH),
          k = sample(f, x, y + edge, TEETH)
        if (Math.min(u, v, j, k) > 92) {
          const residual = l - 0.25 * (u + v + j + k)
          dodge(out, i, detail * enamel * 0.67 * residual * fade((30 - Math.abs(residual)) / 17))
        }
      }
    } else if (lip || gloss || lines) {
      // Keep colour out of the skin triangles at each lip corner. Hair,
      // shadow and near-neutral areas have less lip colour evidence.
      const ends = Math.min(
        (x + 0.5 - p[61].x) ** 2 + (y + 0.5 - p[61].y) ** 2,
        (x + 0.5 - p[291].x) ** 2 + (y + 0.5 - p[291].y) ** 2,
      )
      const coverage =
        border *
        fade((l - 24) / 36) *
        fade((r - g + 1) / 15) *
        fade((r - b + 7) / 21) *
        fade((ends / (span * span) - 0.003) / 0.012)
      if (!coverage) continue
      const u = sample(f, x - dx, y - dy, LIP),
        v = sample(f, x + dx, y + dy, LIP)
      if (u >= 0 && v >= 0) {
        const residual = l - 0.5 * (u + v)
        const subtle = fade((46 - Math.abs(residual)) / 23) * fade((39 - Math.abs(u - v)) / 23)
        // Suppress vertical creases without blurring across the lip seam.
        const fill = lines * Math.min(19, Math.max(0, -residual - 1)) * 0.78
        const shine = gloss * Math.max(0, residual) * 1.1 * fade((l - 72) / 53)
        dodge(out, i, coverage * subtle * (fill + shine))
      }
      const tint = coverage * lip * fade((130 - (r - g)) / 60) * fade((r - 2 * g + b + 4) / 31)
      out[i] += tint * 18
      out[i + 1] -= tint * 9
      out[i + 2] += tint * 5
    }
  }
}

function eyebrows(f: Face) {
  const intensity = f.amount('browColor')
  if (!intensity) return
  const { area: a, input, out, down } = f
  const step = Math.max(3, 0.068 * a.size)
  const edge = Math.max(1, Math.round(a.size * 0.004))
  for (let k = 0; k < a.mask.length; k++) {
    if (a.mask[k] !== BROW) continue
    const x = k % a.w,
      y = Math.floor(k / a.w)
    const i = 4 * ((a.top + y) * input.width + a.left + x)
    if (input.data[i + 3] !== 255) continue
    const l = brightness(input.data, i)
    const ref = sample(f, x - down.x * step, y - down.y * step, SKIN)
    if (ref < 0) continue
    const t = fade((ref - l - 6) / 41) * fade((l - 9) / 36) * edgeWeight(a, x, y, k, BROW, edge)
    dodge(out, i, -t * intensity * 23)
  }
}

export function refineFeatures(f: Face) {
  eyes(f)
  mouth(f)
  eyebrows(f)
  if (f.amount('flashReflection') || f.amount('browEyeDetail')) {
    for (const left of [true, false]) {
      const eye = iris(f, left)
      if (eye) retouchEye(f, eye, left)
    }
  }
}
