import { finishTables, gainAt, gradesBase } from './tables.ts'
import { hasFinish, type FinishSettings } from './settings.ts'

export * from './settings.ts'

const clamp = (x: number) => Math.min(255, Math.max(0, x))
const luma = (r: number, g: number, b: number) => 0.299 * r + 0.587 * g + 0.114 * b
const gradingIndex = (y: number) => gradesBase + 4 * Math.round(y * 16)

function pull(channel: number, amount: number, relative: boolean) {
  const room = relative ? (amount > 0 ? channel : 255 - channel) : 255
  return clamp(channel - amount * room)
}

// Each pixel is independent. Keep the intermediates in floating point and
// quantize only the final mix. Alpha and hidden RGB are copied unchanged.
export function applyFinish(input: ImageData, v: FinishSettings): ImageData {
  if (!hasFinish(v)) return input
  const tables = finishTables(v)
  const { data: t, primary, selective, grade, tone, mix } = tables
  const result = new ImageData(input.width, input.height)
  const out = result.data
  out.set(input.data)
  if (!primary && !selective && !grade && !tone) {
    const table = new Uint8ClampedArray(256 * 4)
    for (let k = 0; k < 256; k++) for (let c = 0; c < 3; c++) table[4 * k + c] = k + mix * (t[4 * k + c] - k)
    for (let i = 0; i < out.length; i += 4) {
      if (!out[i + 3]) continue
      out[i] = table[4 * out[i]]
      out[i + 1] = table[4 * out[i + 1] + 1]
      out[i + 2] = table[4 * out[i + 2] + 2]
    }
    return result
  }
  finishPass(tables)(out, 0, out.length)
  return result
}

function toneAt(t: Float32Array, y: number) {
  const value = y * 16
  const lower = Math.floor(value)
  const i = gradesBase + lower * 4 + 3
  return t[i] + (value - lower) * (t[i + 4] - t[i])
}

type ChannelTransform = (v: number, channel: number) => number

// Both renderers share the same order, masks, calibration and final mix.
// RGBA8 uses the original precomposed byte-indexed levels and gain table.
// Packed float RGB supplies continuous input levels and a separate gain
// evaluated after grading, even when the byte path would fuse the two.
export function finishPass(
  tables: ReturnType<typeof finishTables>,
  floating?: { level: ChannelTransform; gain?: ChannelTransform },
) {
  const {
    data: t,
    primary,
    selective,
    grade,
    after,
    tone,
    matrix: m,
    ink,
    saturation,
    vibrance,
    mix,
    relative,
  } = tables
  const step = floating ? 3 : 4
  const level = floating?.level ?? ((v: number, c: number) => t[4 * v + c])
  const gain = floating ? floating.gain : after ? (v: number, c: number) => gainAt(t, v, c) : undefined
  return (out: Uint8ClampedArray | Float32Array, start: number, end: number) => {
    for (let i = start; i < end; i += step) {
      if (!floating && !out[i + 3]) continue
      let r = level(out[i], 0),
        g = level(out[i + 1], 1),
        b = level(out[i + 2], 2)
      if (primary) {
        // Split off the common neutral amount before rotating any primary.
        const common = Math.min(r, g, b)
        const x = r - common,
          y = g - common,
          z = b - common
        r = clamp(r + m[0] * x + m[3] * y + m[6] * z)
        g = clamp(g + m[1] * x + m[4] * y + m[7] * z)
        b = clamp(b + m[2] * x + m[5] * y + m[8] * z)
      }
      if (selective) {
        // Barycentric decomposition into two adjacent hues and tonal
        // neutrals. The four weights add to 255 for every input colour.
        const hi = Math.max(r, g, b),
          lo = Math.min(r, g, b)
        const mid = Math.max(Math.min(r, g), Math.min(Math.max(r, g), b))
        const a = hi === r ? 0 : hi === g ? 6 : 12
        const c = lo === b ? 3 : lo === r ? 9 : 15
        const d = lo > 127.5 ? 18 : 24
        const p = hi - mid,
          q = mid - lo
        const u = Math.max(0, 2 * lo - 255, 255 - 2 * hi)
        const neutral = 255 - (hi - lo) - u
        r = pull(r, p * ink[a] + q * ink[c] + u * ink[d] + neutral * ink[21], relative)
        g = pull(g, p * ink[a + 1] + q * ink[c + 1] + u * ink[d + 1] + neutral * ink[22], relative)
        b = pull(b, p * ink[a + 2] + q * ink[c + 2] + u * ink[d + 2] + neutral * ink[23], relative)
      }
      if (grade) {
        // Keep the grading ramp continuous before exposure gain. A single
        // table step can become visible when lifting a dark channel by 5 EV.
        const y = 16 * luma(r, g, b)
        const lower = y | 0
        const j = gradesBase + 4 * lower
        const f = y - lower
        r = clamp(r + t[j] + f * (t[j + 4] - t[j]))
        g = clamp(g + t[j + 1] + f * (t[j + 5] - t[j + 1]))
        b = clamp(b + t[j + 2] + f * (t[j + 6] - t[j + 2]))
      }
      if (gain) {
        r = gain(r, 0)
        g = gain(g, 1)
        b = gain(b, 2)
      }
      if (tone) {
        const y = luma(r, g, b)
        const muted = 1 - (Math.max(r, g, b) - Math.min(r, g, b)) / 255
        const sat = saturation * (1 + vibrance * muted * muted)
        const light = y + (floating ? toneAt(t, y) : t[gradingIndex(y) + 3])
        r = clamp(light + (r - y) * sat)
        g = clamp(light + (g - y) * sat)
        b = clamp(light + (b - y) * sat)
      }
      out[i] += mix * (r - out[i])
      out[i + 1] += mix * (g - out[i + 1])
      out[i + 2] += mix * (b - out[i + 2])
    }
  }
}
