import type { Rgb16 } from '../precision/surface.ts'
import { code, delayedRows, level } from '../precision/retouchSurface.ts'
import type { Landmarks } from '../portrait/types.ts'
import { defaultDyeHue, hasGarment, wrinkleAmount, type GarmentEdit } from './settings.ts'
import { fade, garmentSelection } from './selection.ts'
import { garmentDivider } from './divider.ts'
import { createField, radii, tileSize } from './field.ts'

export * from './settings.ts'
export { hasGarmentArea } from './selection.ts'

function limit(x: number, n: number) {
  return Math.max(-n, Math.min(n, x))
}

// The target is a hue direction, never a block of flat RGB. Move only a
// small fraction of the original tone towards the colour's midtone. This
// leaves sufficient gamut to dye pale fabric while conserving the weave.
function dyeTarget(degrees: number) {
  const h = degrees / 60
  const channel = (shift: number) => Math.min(1, Math.max(0, Math.abs(((h + shift) % 6) - 3) - 1))
  const r = channel(0),
    g = channel(4),
    b = channel(2)
  const light = (77 * r + 150 * g + 29 * b) / 256
  return { r: r - light, g: g - light, b: b - light, light }
}

// A patterned region or a hard seam has higher local variance than a
// smooth fold. Also suppress correction where little of the local window
// belongs to the selected fabric.
function confidence(variance: number, support: number, shift?: number) {
  // At the far edge of a window even a binary colour step can have low
  // variance. Its variance / mean-shift ratio still exposes that outlier.
  const edge = shift === undefined ? 1 : 1 - fade(variance / (Math.abs(shift) + 0.15), 74, 122)
  return edge * fade(support, 0.12, 0.68) * (1 - fade(variance, 22 ** 2, 44 ** 2))
}

export function applyGarment(input: ImageData, edit: GarmentEdit, show?: boolean, landmarks?: Landmarks): ImageData
export function applyGarment(input: Rgb16, edit: GarmentEdit, show: false, landmarks?: Landmarks): Rgb16
export function applyGarment(input: ImageData | Rgb16, edit: GarmentEdit, show = false, landmarks?: Landmarks) {
  if (!show && !hasGarment(edit)) return input
  const { width, height, data: src } = input
  const selection = garmentSelection(edit, width, height, landmarks)
  if (!selection) return input

  const upperFine = wrinkleAmount(edit, 'upperFine') / 100,
    upperCoarse = wrinkleAmount(edit, 'upperCoarse') / 100
  const lowerFine = wrinkleAmount(edit, 'lowerFine') / 100,
    lowerCoarse = wrinkleAmount(edit, 'lowerCoarse') / 100
  const split = upperFine !== lowerFine || upperCoarse !== lowerCoarse
  const separate = garmentDivider(width, height, edit.divider, landmarks)
  const fine = upperFine || lowerFine,
    coarse = upperCoarse || lowerCoarse
  const dust = (edit.dust ?? 0) / 100,
    lint = (edit.lint ?? 0) / 100,
    sweat = (edit.sweat ?? 0) / 100
  const edge = (edit.edge ?? 0) / 100
  const dye = (edit.dye ?? 0) / 100
  const target = dyeTarget(edit.dyeHue ?? defaultDyeHue)
  const texture = (edit.texture ?? 0) / 100,
    white = (edit.white ?? 0) / 100,
    dark = (edit.dark ?? 0) / 100
  const neutral = (edit.neutral ?? 0) / 100,
    saturation = (edit.saturation ?? 0) / 100,
    brightness = (edit.brightness ?? 0) / 100
  const s = radii(Math.max(width, height))
  const margin = show
    ? 0
    : Math.max(
        dust || lint ? s.dust : 0,
        texture ? s.weave : 0,
        fine || edge ? s.small : 0,
        coarse ? s.large : 0,
        sweat ? s.stain : 0,
      )
  const field = createField(input, selection.weight, edit.range, margin, !!sweat)
  let result: ImageData | undefined
  const { left, right, top, bottom } = selection
  // Keep one row of tiles and a halo of still-needed source rows. Adjacent
  // tiles must never read an already smoothed fold, recoloured hem or dust fix.
  const packed = src instanceof Uint16Array
  const step = packed ? 3 : 4
  const ring = packed ? delayedRows({ width, height, data: src }, top, bottom, tileSize, margin) : undefined
  for (let row = top; row < bottom; row += tileSize) {
    const endY = Math.min(bottom, row + tileSize)
    ring?.start(row, endY)
    for (let col = left; col < right; col += tileSize) {
      const endX = Math.min(right, col + tileSize)
      if (!selection.intersects(col, row, endX, endY) || !field.fill(col, row, endX, endY)) continue
      if (!result && !packed) {
        result = new ImageData(width, height)
        result.data.set(src)
      }
      const dst = result?.data ?? src
      for (let y = row; y < endY; y++)
        for (let x = col, p = (y * width + col) * step; x < endX; x++, p += step) {
          const weight = field.weight(x, y)
          if (!weight) continue
          const part = split || show ? separate.upper(x, y) : 0
          if (show) {
            // Two colours mark the actual smooth upper/lower transition.
            // This branch is preview-only and never participates in an export.
            const amount = weight * 0.52
            dst[p] += (65 + 190 * part - src[p]) * amount
            dst[p + 1] += (156 - 91 * part - src[p + 1]) * amount
            dst[p + 2] += (255 - 185 * part - src[p + 2]) * amount
            continue
          }
          const red = packed ? level(src[p]) : src[p]
          const green = packed ? level(src[p + 1]) : src[p + 1]
          const blue = packed ? level(src[p + 2]) : src[p + 2]
          let r = red, g = green, b = blue
          let light = (77 * r + 150 * g + 29 * b) / 256
          let delta = 0
          if (margin) {
            const inner = field.measure(x, y, s.weave)
            const weave = inner.mean
            const high = light - weave
            const absHigh = Math.abs(high)
            let fixed = 0
            if ((dust || lint) && absHigh > 5) {
              const repair = field.defect(x, y, s.dust, dust, lint)
              if (repair.amount) {
                fixed = repair.amount
                r += (repair.r - r) * fixed
                g += (repair.g - g) * fixed
                b += (repair.b - b) * fixed
                light = (77 * r + 150 * g + 29 * b) / 256
              }
            }
            // Do not sharpen an isolated outlier or amplify low-level noise.
            if (texture)
              delta +=
                texture * 0.8 * high * fade(absHigh, 1.2, 4) * (1 - fade(absHigh, 14, 31)) * (1 - fixed)
            const safe = (1 - fade(absHigh, 8, 24)) * (1 - fixed)
            if (safe && (fine || coarse || edge)) {
              // Preserve both the high-frequency weave and the low-frequency
              // drape. Attenuate the two intervening luminance bands only.
              const mid = field.measure(x, y, s.small)
              const middle = mid.mean
              const amount = lowerFine + part * (upperFine - lowerFine)
              // Refine uneven illumination only on the *inside* of a hem.
              // A partial window means the selected cloth ends nearby. No
              // outside colour, silhouette displacement or inferred fill.
              const rim = edge * (1 - fade(mid.support, 0.58, 0.96))
              // Keep a residual even at maximum strength. A single box has a
              // small negative frequency lobe and can otherwise invert folds.
              if (amount || rim)
                delta +=
                  safe *
                  (0.82 * amount + 0.78 * rim * (1 - 0.82 * amount)) *
                  limit(middle - weave, 23) *
                  confidence(mid.variance, mid.support, middle - weave)
              const broad = lowerCoarse + part * (upperCoarse - lowerCoarse)
              if (broad) {
                const outer = field.measure(x, y, s.large)
                delta +=
                  safe *
                  broad *
                  0.77 *
                  limit(outer.mean - middle, 32) *
                  confidence(outer.variance, outer.support, outer.mean - middle)
              }
            }
            if (sweat && safe) {
              const near = field.measure(x, y, s.stain, true)
              const redShift = near.red - near.mean - (r - light)
              const blueShift = near.blue - near.mean - (b - light)
              const shadow = near.mean - weave
              const pale = 1 - fade(Math.abs(near.red - near.blue), 20, 66)
              // Require a darker patch or local yellowing. Uniform material,
              // hard boundaries and the deep blacks of a suit are left alone.
              const mismatch = Math.max(fade(shadow, 3, 17), pale * fade(blueShift, 5, 19))
              const mix =
                sweat * safe * confidence(near.variance, near.support) * fade(near.mean, 40, 110) * mismatch
              delta += mix * 0.67 * Math.max(0, Math.min(shadow, 32))
              const dr = limit(redShift, 22) * mix * 0.72,
                db = limit(blueShift, 22) * mix * 0.72
              r += dr
              g -= (77 * dr + 29 * db) / 150
              b += db
            }
          }
          const spread = Math.max(r, g, b) - Math.min(r, g, b)
          const plain = 1 - fade(spread, 27, 82)
          // White lifting and decontamination target low-chroma fabrics.
          // Dark lifting is proportional to the source tone to keep black
          // points anchored, rather than laying a grey veil over a suit.
          if (white) delta += plain * white * 0.55 * (255 - light) * fade(light, 110, 180)
          if (dark) delta += plain * dark * 0.43 * light * (1 - fade(light, 53, 137))
          if (brightness) delta += (brightness * light * (255 - light)) / 255
          let tone = Math.max(0, Math.min(255, light + delta))
          const clean = 1 - 0.84 * plain * neutral
          let gain = (1 + saturation) * clean
          if (dye) {
            // Keep clipped highlights and black points anchored. Preserve the
            // relative brightness of neighbouring threads instead of painting
            // the same colour at each pixel or altering the selection itself.
            const mix = dye * fade(tone, 2, 42) * (1 - fade(tone, 220, 254))
            tone += (target.light * 255 - tone) * 0.22 * mix
            const vivid = 0.86 * Math.min(tone / target.light, (255 - tone) / (1 - target.light))
            const original = clean * (1 - mix)
            r = light + original * (r - light) + mix * vivid * target.r
            g = light + original * (g - light) + mix * vivid * target.g
            b = light + original * (b - light) + mix * vivid * target.b
            gain = 1 + saturation
          }
          const highest = Math.max(r, g, b) - light,
            lowest = light - Math.min(r, g, b)
          if (highest * gain > 255 - tone) gain = (255 - tone) / highest
          if (lowest * gain > tone) gain = tone / lowest
          const dr = weight * (tone + gain * (r - light) - red)
          const dg = weight * (tone + gain * (g - light) - green)
          const db = weight * (tone + gain * (b - light) - blue)
          if (ring) {
            const index = ring.offset(y) + x * 3
            ring.output[index] = code(red + dr)
            ring.output[index + 1] = code(green + dg)
            ring.output[index + 2] = code(blue + db)
          } else {
            dst[p] += dr
            dst[p + 1] += dg
            dst[p + 2] += db
          }
        }
    }
    ring?.commit(endY)
  }
  return result ?? input
}
