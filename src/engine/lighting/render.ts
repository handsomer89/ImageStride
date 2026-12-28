import type { Rgb16 } from '../precision/surface.ts'
import type { SceneTransfer } from '../precision/scene.ts'
import type { Landmarks } from '../portrait/types.ts'
import { lightingFields } from './field.ts'
import { toLinear } from './illumination.ts'
import { hasLighting, type LightingEdit } from './settings.ts'
import { smooth } from './surface.ts'

// Quantization is performed only on the gain, after all lights and masks
// have been added in stops. Use a common shoulder on all channels to avoid
// clipping one channel before the others or washing out textured highlights.
const response = Float32Array.from({ length: 8193 }, (_, i) => 2 ** ((i - 4096) / 1024))
const toSrgb = Uint8ClampedArray.from({ length: 65536 }, (_, i) => {
  const v = i / 65535
  return 255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055)
})
const encode = (v: number) => (v >= 1 ? 255 : v <= 0 ? 0 : toSrgb[(v * 65535 + 0.5) | 0])
const gain = (ev: number) => response[Math.max(0, Math.min(8192, (ev * 1024 + 4096.5) | 0))]

// The legacy renderer rounds each gain to the nearest 1/1024 stop. Use
// continuous interpolation in the high-precision path to avoid banding.
function smoothGain(ev: number) {
  const x = Math.max(0, Math.min(8192, ev * 1024 + 4096))
  const left = Math.min(8191, Math.floor(x))
  return Math.fround(response[left] + (response[left + 1] - response[left]) * (x - left))
}

export function applyLighting(input: ImageData, edit: LightingEdit, landmarks?: Landmarks): ImageData {
  return illuminate(input, edit, landmarks) ?? input
}

export function applyLighting16(input: Rgb16, edit: LightingEdit, transfer: SceneTransfer, landmarks?: Landmarks) {
  illuminate(input, edit, landmarks, transfer)
}

function illuminate(
  input: ImageData | Rgb16,
  edit: LightingEdit,
  landmarks?: Landmarks,
  transfer?: SceneTransfer,
) {
  if (!hasLighting(edit)) return
  const { width, height, data } = input
  const { width: w, height: h, layers } = lightingFields(input, edit, landmarks, transfer?.inverse)
  if (!layers.length) return
  const protect = edit.highlights / 100
  const left = new Uint16Array(width),
    right = new Uint16Array(width),
    mix = new Float32Array(width)
  const row = new Float32Array(width * 3)
  for (let x = 0; x < width; x++) {
    const u = Math.max(0, Math.min(w - 1, ((x + 0.5) * w) / width - 0.5))
    left[x] = u | 0
    right[x] = Math.min(w - 1, left[x] + 1)
    mix[x] = u - left[x]
  }
  // Full-resolution RGB16 is private to this pipeline. Apply each completed
  // light field in place, after all metering and shadow analysis are done.
  const out = transfer ? undefined : new ImageData(width, height)
  const result = out?.data ?? data
  const channels = transfer ? 3 : 4
  const linear = transfer?.inverse ?? toLinear
  const write = transfer ? (v: number) => Math.round(257 * transfer.display(Math.max(0, v))) : encode
  const exposure = transfer ? smoothGain : gain
  for (let y = 0, index = 0; y < height; y++) {
    const v = Math.max(0, Math.min(h - 1, ((y + 0.5) * h) / height - 0.5))
    const y0 = v | 0,
      b0 = y0 * w,
      b1 = Math.min(h - 1, y0 + 1) * w
    const t = v - y0
    row.fill(0)
    for (let l = 0; l < layers.length; l++) {
      const { mask, light, plane } = layers[l]
      for (let x = 0, j = 0; x < width; x++, j += 3) {
        const alpha = mask ? mask(x, y) : 1
        if (!alpha) continue
        const dx = mix[x]
        const a = (1 - t) * (1 - dx) * alpha,
          b = (1 - t) * dx * alpha,
          c = t * (1 - dx) * alpha,
          d = t * dx * alpha
        let p = b0 + left[x],
          q = b0 + right[x],
          s = b1 + left[x],
          r = b1 + right[x]
        row[j] += light[p] * a + light[q] * b + light[s] * c + light[r] * d
        p += plane
        q += plane
        s += plane
        r += plane
        row[j + 1] += light[p] * a + light[q] * b + light[s] * c + light[r] * d
        row[j + 2] +=
          light[p + plane] * a + light[q + plane] * b + light[s + plane] * c + light[r + plane] * d
      }
    }
    for (let j = 0; j < width * 3; j += 3, index += channels) {
      if (!transfer) result[index + 3] = data[index + 3]
      if ((!transfer && !data[index + 3]) || (!row[j] && !row[j + 1] && !row[j + 2])) {
        if (transfer) continue
        result[index] = data[index]
        result[index + 1] = data[index + 1]
        result[index + 2] = data[index + 2]
        continue
      }
      const r = linear[data[index]],
        g = linear[data[index + 1]],
        b = linear[data[index + 2]]
      const rg = exposure(row[j]),
        gg = exposure(row[j + 1]),
        bg = exposure(row[j + 2])
      const increase = Math.max(0, r * (rg - 1), g * (gg - 1), b * (bg - 1))
      const shoulder = 1 / (1 + increase * protect)
      const peak = Math.max(r, g, b)
      // An already clipped white area has no reliable chroma.
      const retain = increase > 0 && peak > 0.78 ? protect * smooth((peak - 0.78) / 0.22) : 0
      const neutral = retain ? retain * (1 + increase / peak) : 0
      result[index] = write(r * (rg * (1 - retain) + neutral) * shoulder)
      result[index + 1] = write(g * (gg * (1 - retain) + neutral) * shoulder)
      result[index + 2] = write(b * (bg * (1 - retain) + neutral) * shoulder)
    }
  }
  return out
}
