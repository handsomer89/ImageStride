import type { Landmarks, Point } from '../portrait/types.ts'
import { fade } from './selection.ts'
import type { Divider } from './settings.ts'

export const defaultDivider = 56
type Waist = { x: number; y: number; dx: number; dy: number; length2: number }

function visible(p?: Point) {
  return (
    p &&
    Number.isFinite(p.x) &&
    Number.isFinite(p.y) &&
    p.x >= 0 &&
    p.x <= 1 &&
    p.y >= 0 &&
    p.y <= 1 &&
    (p.visibility ?? 0) >= 0.55
  )
}

// The clothing class does not identify shirts and trousers. Reuse only
// complete, visible torsos. A missing hip (common on portraits) is not an
// estimate of the waistline. The fallback is explicitly labelled manual.
function waists(width: number, height: number, landmarks?: Landmarks) {
  const result: Waist[] = []
  for (const body of landmarks?.bodies ?? []) {
    if (![11, 12, 23, 24].every((k) => visible(body[k]))) continue
    const x = (body[11].x + body[12].x) * 0.5 * width,
      y = (body[11].y + body[12].y) * 0.5 * height
    const dx = (body[23].x + body[24].x) * 0.5 * width - x
    const dy = (body[23].y + body[24].y) * 0.5 * height - y
    const length2 = dx * dx + dy * dy
    if (length2 < (0.035 * Math.min(width, height)) ** 2) continue
    result.push({ x: x + 0.87 * dx, y: y + 0.87 * dy, dx, dy, length2 })
  }
  return result
}

export function garmentDivider(width: number, height: number, divider?: Divider, landmarks?: Landmarks) {
  const bodies = waists(width, height, landmarks)
  if (bodies.length && divider?.position === undefined) {
    // Associate a pixel to the closest torso axis in units of body length.
    // Use a smooth transition near the belt and at equidistant body axes.
    function upper(x: number, y: number) {
      let blend = 0,
        sum = 0
      for (let i = 0; i < bodies.length; i++) {
        const { x: cx, y: cy, dx, dy, length2 } = bodies[i]
        const u = x + 0.5 - cx,
          v = y + 0.5 - cy
        const along = (u * dx + v * dy) / length2
        const part = 1 - fade(along, -0.095, 0.095)
        if (bodies.length === 1) return part
        const across = (u * dy - v * dx) / length2
        const distance = 0.025 + across * across + along * along * 0.14
        const weight = 1 / (distance * distance)
        blend += part * weight
        sum += weight
      }
      return blend / sum
    }
    return { automatic: true, hasPose: true, upper }
  }
  const side = divider?.from ?? 'top'
  const seam = (divider?.position ?? defaultDivider) / 100
  const column = side === 'left' || side === 'right'
  const reverse = side === 'bottom' || side === 'right'
  function upper(x: number, y: number) {
    const location = column ? (x + 0.5) / width : (y + 0.5) / height
    return 1 - fade(reverse ? 1 - location : location, seam - 0.027, seam + 0.027)
  }
  return { automatic: false, hasPose: bodies.length > 0, upper }
}
