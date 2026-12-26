import { defaults, gains, tonalDelta } from '../imaging.ts'
import {
  groupActive,
  hasLevel,
  hasPrimary,
  primaries,
  ranges,
  type FinishSettings,
  type Level,
  type Wheel,
} from './settings.ts'

// One 256 × 18 RGBA32F table shared by the WebGL and CPU paths. The first
// rows pack the levels and gain curves. The last 16 pack 4096 grading
// offsets in RGB and post-contrast corrections in alpha.
export const rows = 18
const row = 256 * 4
export const gainsBase = row
export const gradesBase = 2 * row
const clamp = (x: number) => Math.min(1, Math.max(0, x))
const luma = (r: number, g: number, b: number) => 0.299 * r + 0.587 * g + 0.114 * b
function ramp(x: number) {
  const t = clamp(x)
  return t * t * (3 - 2 * t)
}

export function levelValue(x: number, v: Level) {
  if (!hasLevel(v)) return x
  const t = clamp((x - v.black) / (v.white - v.black))
  return v.outputBlack + (v.outputWhite - v.outputBlack) * t ** (1 / v.gamma)
}

// A unit hue in RGB with its luma removed. This keeps chroma and
// luminance controls independent until the output reaches the gamut.
function chroma(hue: number) {
  const h = ((hue + 360) % 360) / 60
  const r = clamp(Math.abs(h - 3) - 1)
  const g = clamp(2 - Math.abs(h - 2))
  const b = clamp(2 - Math.abs(h - 4))
  const y = luma(r, g, b)
  return [r - y, g - y, b - y]
}

function calibrate(v: FinishSettings['calibration']) {
  const matrix = new Float32Array(9)
  for (const [i, key] of primaries.entries()) {
    const { hue, saturation } = v[key]
    const before = chroma(i * 120)
    const after = chroma(i * 120 + hue * 0.35)
    for (let j = 0; j < 3; j++) matrix[i * 3 + j] = after[j] * (1 + saturation / 100) - before[j]
  }
  return matrix
}

function inkTable(v: FinishSettings['selective']) {
  const table = new Float32Array(3 * ranges.length)
  for (const [i, key] of ranges.entries()) {
    const { cyan, magenta, yellow, black } = v[key]
    for (const [j, value] of [cyan, magenta, yellow].entries()) {
      table[3 * i + j] = Math.max(-100, Math.min(100, value + black)) / (100 * 255)
    }
  }
  return table
}

function wheel(v: Wheel) {
  return chroma(v.hue).map((value) => value * v.saturation * 1.06 + v.luminance * 0.7)
}
function gradingTable(data: Float32Array, v: FinishSettings['grade'], shadowTint: number) {
  const dark = wheel(v.shadows),
    mid = wheel(v.midtones),
    bright = wheel(v.highlights),
    all = wheel(v.global)
  const pivot = 0.5 - v.balance * 0.0025
  const overlap = 0.007 * v.blend
  const shadowEnd = pivot + (1 - pivot) * overlap
  const highlightStart = pivot * (1 - overlap)
  for (let i = 0; i < 4096; i++) {
    const t = Math.min(1, i / 4080)
    const shadows = 1 - ramp(t / shadowEnd)
    const highlights = ramp((t - highlightStart) / (1 - highlightStart))
    const midtones = Math.max(0, 1 - shadows - highlights)
    const neutral = shadowTint * 0.64 * (1 - t) ** 2
    const envelope = 4 * t * (1 - t)
    for (let j = 0; j < 3; j++) {
      const offset = all[j] + dark[j] * shadows + mid[j] * midtones + bright[j] * highlights
      data[gradesBase + i * 4 + j] = (offset + neutral * (j === 1 ? -0.413 : 0.587)) * envelope
    }
  }
}

export function gainAt(data: Float32Array, v: number, c: number) {
  const lo = v | 0
  const pos = gainsBase + 4 * lo + c
  return lo >= 255 ? data[pos] : data[pos] + (data[pos + 4] - data[pos]) * (v - lo)
}

export function finishTables(v: FinishSettings) {
  const { levels, post } = v
  const data = new Float32Array(256 * rows * 4)
  const primary = primaries.some((k) => hasPrimary(v.calibration[k]))
  const selective = groupActive.selective(v)
  const grade = groupActive.grade(v) || !!v.calibration.shadowTint
  const gain = !!(post.exposure || post.temp || post.tint)
  const after = gain && (primary || selective || grade)
  const tone = !!(
    post.contrast ||
    post.shadows ||
    post.highlights ||
    post.whites ||
    post.blacks ||
    post.vibrance ||
    post.saturation
  )
  if (gain) {
    const red = gains(post.exposure + post.temp * 0.006 + post.tint * 0.003)
    const green = gains(post.exposure - post.tint * 0.004)
    const blue = gains(post.exposure - post.temp * 0.008 + post.tint * 0.003)
    for (let i = 0; i < 256; i++) {
      const j = gainsBase + 4 * i
      data[j] = red[i]
      data[j + 1] = green[i]
      data[j + 2] = blue[i]
    }
  }
  for (const [c, key] of primaries.entries()) {
    for (let i = 0; i < 256; i++) {
      const x = levelValue(levelValue(i, levels[key]), levels.rgb)
      data[i * 4 + c] = gain && !after ? gainAt(data, x, c) : x
    }
  }
  if (grade) gradingTable(data, v.grade, v.calibration.shadowTint)
  if (tone) {
    const delta = tonalDelta({ ...defaults, ...post })
    for (let i = 0; i < 4096; i++) data[gradesBase + i * 4 + 3] = delta[i]
  }
  return {
    data,
    primary,
    selective,
    grade,
    after,
    tone,
    matrix: calibrate(v.calibration),
    ink: inkTable(v.selective),
    saturation: 1 + post.saturation / 100,
    vibrance: post.vibrance / 100,
    mix: v.strength / 100,
    relative: v.selective.relative,
  }
}
