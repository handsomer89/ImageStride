import type { BackgroundEdit } from '../masks/backdrop.ts'
import { liquify, type Warp } from '../liquify.ts'
import { sculpt, sampleWarp, type Portrait } from '../portrait/shape.ts'
import type { Body, Shape } from '../portrait/types.ts'
import { contour, unit, type GuardEdit } from './mask.ts'
import { alphaReader, coverageFor, movedContour, type ReadAlpha } from './coverage.ts'
import { revealBackground } from './reveal.ts'

export {
  guardConfig,
  guardDefaults,
  paintGuard,
  showGuard,
  transformGuard,
  type GuardEdit,
  type GuardSettings,
} from './mask.ts'

/** Preserve the original deformation fields. Separate the movement of the
 * foreground from that of the background at the inverse sampling stage. */
export function reshape(
  input: ImageData,
  faces: Portrait<Shape>[],
  bodies: Portrait<Body>[],
  warps: Warp[],
  guard?: GuardEdit,
  background?: BackgroundEdit,
): ImageData {
  if (!faces.length && !bodies.length && !warps.length) return input
  if (!guard?.enabled || !(guard.strength > 0) || (!guard.manual && !faces.length && !bodies.length)) {
    return liquify(sculpt(input, faces, bodies), warps)
  }
  const { width, height } = input
  const strength = unit(guard.strength / 100)
  const raster = guard.matte
  const mask = contour(guard)
  const alpha = coverageFor(input, raster, mask, !guard.range)
  const frozen = guard.freeze && alphaReader(guard.freeze, width, height)
  const backgroundAt = revealBackground(input, raster, mask, alpha, background)
  const sparse =
    guard.manual && warps.length && (faces.length || bodies.length)
      ? movedContour(width, height, alpha)
      : undefined
  const behind = new Float64Array(3),
    prior = new Float64Array(3)
  const pixel = new Uint8ClampedArray(4)
  const foreground = new Float64Array(3)
  const cutout = background?.mode === 'transparent'
  const natural = !background || background.mode === 'blur'
  const coarse = Math.max(0, Math.min(width / raster.w, height / raster.h) - 4)
  function pass(coverage: ReadAlpha, track: boolean): typeof sampleWarp {
    // Weight each tap independently: an opaque strand crossing a high-contrast
    // rail should carry its own colour, never a sample of the old rail.
    let revealed = 0,
      translucent = false
    function tap(src: ImageData, px: number, py: number, w: number, target: number) {
      if (!w) return 0
      const at = (py * width + px) * 4
      if (src.data[at + 3] !== 255) {
        translucent = true
        return 0
      }
      let a = coverage(px, py)
      if (natural && a < 1) {
        // A soft matte on a photograph is a confidence estimate. When the
        // colour actually crosses a garment seam, use its original sample.
        const change = Math.max(
          Math.abs(src.data[at] - pixel[0]),
          Math.abs(src.data[at + 1] - pixel[1]),
          Math.abs(src.data[at + 2] - pixel[2]),
        )
        const uncovered = !a && target > 0 && (target >= 0.12 || change > 32)
        if (uncovered || (coarse > 0 && a < 0.08 && target > 0.5)) {
          if (!revealed) prior.fill(0)
          for (let c = 0; c < 3; c++) prior[c] += w * src.data[at + c]
          revealed += w
          return 0
        }
        const support = unit((a - 0.08) / 0.84)
        const evidence = Math.max(a, target)
        const texture = unit((change - 5) / 15) * unit((evidence - 0.08) / 0.24)
        const edge = unit((change - 25) / 40) * unit((evidence - 0.05) / 0.05)
        a = Math.max(support * support * (3 - 2 * support), texture, edge)
      }
      if (!a) return 0
      const known = !natural && a < 1 && backgroundAt(px, py, prior)
      for (let c = 0; c < 3; c++) {
        const value = src.data[at + c]
        foreground[c] += w * (known ? value - (1 - a) * prior[c] : a * value)
      }
      return w * a
    }
    return (src, dst, i, sx, sy) => {
      const x = (i / 4) % width,
        y = (i / 4 / width) | 0
      if (frozen) {
        // Both ends are constrained. Dragging a neighbouring area must not
        // duplicate the protected pixels on the far side of the brush.
        const hold = Math.max(frozen(x, y), frozen(sx, sy)) * strength
        if (hold >= 1) return
        sx += hold * (x - sx)
        sy += hold * (y - sy)
      }
      sx = Math.max(0, Math.min(width - 1, sx))
      sy = Math.max(0, Math.min(height - 1, sy))
      if (cutout) {
        sampleWarp(src, dst, i, sx, sy)
        return
      }
      // At this distance even a 255-level opaque edge changes by less than 0.5.
      if (src.data[i + 3] === 255 && Math.abs(x - sx) + Math.abs(y - sy) < 1 / 512) return
      const moved = coverage(sx, sy)
      const old = coverage(x, y)
      if (track && Math.abs(moved - old) > 1 / 65534) sparse!.remember(x, y, moved)
      // The output starts as a copy of this pass's input. Both coordinates
      // are on visible background, so 100% protection is bit-exact.
      if (!moved && !old && strength === 1) return
      if (moved === 1) {
        sampleWarp(src, dst, i, sx, sy)
        return
      }
      // At partial strength interpolate the background coordinate, not two
      // colours, to avoid drawing a double line at intermediate positions.
      const bx = strength === 1 ? x : sx + (x - sx) * strength
      const by = strength === 1 ? y : sy + (y - sy) * strength
      const target = strength === 1 ? old : coverage(bx, by)
      const visible = !target
      if (!moved && visible) {
        sampleWarp(src, dst, i, bx, by)
        return
      }
      sampleWarp(src, dst, i, sx, sy)
      // The source's alpha is authoritative for a cutout. Hidden colours
      // must not contribute to the filled border of a transparent image.
      if (dst[i + 3] !== 255) return
      // Both samples can occupy the same bilinear footprint at a very low
      // guard strength. Fade the residual, so disabling protection is continuous.
      const blend =
        strength === 1 ? 1 : Math.min(1, Math.max(strength, Math.abs(sx - bx) + Math.abs(sy - by)))
      if (blend < 1 / 512) return
      if (visible || natural) {
        if (strength === 1) {
          pixel[0] = src.data[i]
          pixel[1] = src.data[i + 1]
          pixel[2] = src.data[i + 2]
          pixel[3] = src.data[i + 3]
        } else sampleWarp(src, pixel, 0, bx, by)
        if (pixel[3] !== 255) return
        behind[0] = pixel[0]
        behind[1] = pixel[1]
        behind[2] = pixel[2]
      } else if (!natural && !backgroundAt(bx, by, behind)) return
      // For a known plate subtract its contribution without clipping the
      // intermediate. Clipping before recomposition breaks the identity at
      // zero displacement whenever the supplied matte is imperfect.
      foreground.fill(0)
      revealed = 0
      translucent = false
      const ix = sx | 0,
        iy = sy | 0
      const rx = Math.min(width - 1, ix + 1),
        bottom = Math.min(height - 1, iy + 1)
      const u = sx - ix,
        v = sy - iy
      const total =
        tap(src, ix, iy, (1 - u) * (1 - v), target) +
        tap(src, rx, iy, u * (1 - v), target) +
        tap(src, ix, bottom, (1 - u) * v, target) +
        tap(src, rx, bottom, u * v, target)
      if (translucent) return
      const support = 1 - total
      if (revealed > 0) {
        for (let c = 0; c < 3; c++) prior[c] /= revealed
        // A visible tap just across the edge is a better colour estimate
        // than a remote matte cell. Long verified lines take precedence.
        const span = Math.max(Math.abs(sx - bx), Math.abs(sy - by))
        const local = coarse ? unit((coarse * 0.8 - span) / (coarse * 0.55)) : 0
        if (!backgroundAt(bx, by, prior, local)) return
      }
      for (let k = 0; k < 3; k++) {
        const value = foreground[k] + (support - revealed) * behind[k] + revealed * prior[k]
        dst[i + k] = blend === 1 ? value : dst[i + k] + (value - dst[i + k]) * blend
      }
    }
  }
  const shaped = sculpt(input, faces, bodies, pass(alpha, !!sparse))
  if (!guard.manual || !warps.length) return liquify(shaped, warps)
  return liquify(shaped, warps, pass(sparse?.sample ?? alpha, false))
}
