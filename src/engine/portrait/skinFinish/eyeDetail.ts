import { BROW, EYE, LID, brightness, dodge, fade, type Face } from './area.ts'
import type { Iris } from './eyeCare.ts'

// Require an edge to continue on both adjacent scanlines. Work on tonal
// transitions only, never amplify a local extremum or an isolated grain.
export function sharpenEye(
  f: Face,
  eye: Iris,
  left: boolean,
  strength: number,
  protectedAt?: (x: number, y: number) => boolean,
) {
  const {
    area: a,
    input: { data, width },
    out,
    right,
    down,
  } = f
  const { center, radius, span } = eye
  const { points } = a
  const browVisible = (left ? [70, 105, 107] : [300, 334, 336]).every(
    (k) => points[k] && (points[k].visibility ?? 1) >= 0.65,
  )
  const step = Math.max(2, Math.min(12, Math.round(span * 0.052)))
  const side = Math.max(1, Math.round(step * 0.5))
  const directions = [
    [1, 0],
    [0, 1],
    [Math.SQRT1_2, Math.SQRT1_2],
    [Math.SQRT1_2, -Math.SQRT1_2],
  ].map(([u, v]) => {
    const x = u * right.x + v * down.x,
      y = u * right.y + v * down.y
    return {
      dx: Math.round(x * step),
      dy: Math.round(y * step),
      tx: Math.round(-y * side),
      ty: Math.round(x * side),
    }
  })
  const limit = span * 1.32
  const x1 = Math.min(a.w, Math.ceil(center.x + limit)),
    y1 = Math.min(a.h, Math.ceil(center.y + limit))
  function at(x: number, y: number, brow: boolean) {
    if (x < 0 || y < 0 || x >= a.w || y >= a.h) return -1
    const label = a.mask[y * a.w + x]
    if (brow ? label !== BROW : label !== EYE && label !== LID) return -1
    if (!brow && protectedAt?.(x, y)) return -1
    const i = ((a.top + y) * width + a.left + x) * 4
    if (data[i + 3] !== 255) return -1
    const high = Math.max(data[i], data[i + 1], data[i + 2])
    if (high > 224 || high - Math.min(data[i], data[i + 1], data[i + 2]) > 70) return -1
    return brightness(data, i)
  }
  for (let y = Math.max(0, Math.floor(center.y - limit)); y < y1; y++)
    for (let x = Math.max(0, Math.floor(center.x - limit)); x < x1; x++) {
      const label = a.mask[y * a.w + x]
      const brow = label === BROW
      if (!brow && label !== EYE && label !== LID) continue
      const px = x + 0.5 - center.x,
        py = y + 0.5 - center.y
      const u = (px * right.x + py * right.y) / span,
        v = (px * down.x + py * down.y) / span
      if (
        brow
          ? !browVisible || Math.abs(u) > 0.92 || v > -0.1 || v < -1.16
          : Math.abs(u) > 0.68 || Math.abs(v) > 0.39
      )
        continue
      if (!brow && px * px + py * py < 0.18 * radius * radius) continue
      const light = at(x, y, brow)
      if (light < 15 || light > 203) continue
      let best = 0
      for (const { dx, dy, tx, ty } of directions) {
        const l = at(x - dx, y - dy, brow),
          r = at(x + dx, y + dy, brow)
        if (l < 0 || r < 0 || Math.abs(r - l) < 14) continue
        const l1 = at(x - dx - tx, y - dy - ty, brow),
          r1 = at(x + dx - tx, y + dy - ty, brow)
        const l2 = at(x - dx + tx, y - dy + ty, brow),
          r2 = at(x + dx + tx, y + dy + ty, brow)
        const a1 = at(x - tx, y - ty, brow),
          a2 = at(x + tx, y + ty, brow)
        if (Math.min(l1, r1, l2, r2, a1, a2) < 0) continue
        const sign = Math.sign(r - l)
        const coherent = Math.min(Math.abs(r - l), (r1 - l1) * sign, (r2 - l2) * sign)
        if (coherent < 12) continue
        const low = (l1 + 2 * l + l2) * 0.25,
          high = (r1 + 2 * r + r2) * 0.25
        const smooth = (a1 + 2 * light + a2) * 0.25
        const delta = smooth - (low + high) * 0.5
        const room = delta > 0 ? Math.max(low, high) - light : light - Math.min(low, high)
        if (room <= 1) continue
        const confidence =
          fade((coherent - 12) / 22) *
          fade((174 - Math.abs(high - low)) / 58) *
          fade((16 - Math.abs(light - smooth)) / 10)
        const lift = Math.sign(delta) * Math.min(12, 0.76 * Math.abs(delta), room * 0.65) * confidence
        if (Math.abs(lift) > Math.abs(best)) best = lift
      }
      if (best) dodge(out, ((a.top + y) * width + a.left + x) * 4, best * strength)
    }
}
