import { fromDisplay, toDisplay, inverse, display, lookup, prepareTransfer } from '../srgb.ts'
import { lumaCurve, mapLuma, mapLinearLuma } from '../luma.ts'
export { fromDisplay, toDisplay } from '../srgb.ts'
import type { Edit } from '../../core/model.ts'
import { responses, type RawProfile } from '../develop/profile.ts'
import { defaults, tonalDelta } from '../imaging.ts'
import { floatCurve } from '../curves.ts'
import { floatLut } from '../lut.ts'
import { buildTable, mixPixel } from '../mixer.ts'
import { maskFor } from '../localAdjust.ts'
import { feather, hasRegion, regionWeights, type RegionLayer } from '../masks/semantic.ts'
import { sampleMap, unpack, type Raster } from '../masks/raster.ts'
import { needsShoulder, type LinearSurface } from './surface.ts'

export function colorParameters(edit: Edit) {
  const { exposure = 0, temp = 0, tint = 0 } = edit.values
  const ev = edit.softExposure ? 0 : exposure
  return {
    red: Math.fround(2 ** (ev + temp * 0.006 + tint * 0.003)),
    green: Math.fround(2 ** (ev - tint * 0.004)),
    blue: Math.fround(2 ** (ev - temp * 0.008 + tint * 0.003)),
    softGain: Math.fround(edit.softExposure ? 2 ** (1.6 * exposure) : 1),
  }
}

// Existing grading controls use display RGB in 0…255 coordinates. Keep
// fractional values in that domain, with a single conversion to integer
// codes at the surface boundary. Transfer tables are shared by all tiles.
const f = Math.fround
const bound = (v: number) => Math.max(0, Math.min(255, v))
const luma = (r: number, g: number, b: number) => f(0.299 * r + 0.587 * g + 0.114 * b)
export function thumbnailChannel(code: number) {
  prepareTransfer()
  return display[code]
}
const shoulder = (v: number) => v > 0.48 ? f(1 - 0.52 * Math.exp((0.48 - v) / 0.52)) : v

// A RAW profile is explicitly defined on the camera rendering before
// global controls. Preserve that order, including the portrait hue guard.
function profileStage({ kind, amount }: RawProfile) {
  const tone = floatCurve(responses[kind])
  const strength = amount / 100
  const sample = (v: number) => v + (lookup(tone, v * 257) - v) * strength
  return (dst: Float32Array, i: number) => {
    const r = dst[i], g = dst[i + 1], b = dst[i + 2]
    const y = (77 * r + 150 * g + 29 * b) / 256
    const blend = kind === 'portrait' && y > 104 ? strength * Math.min(0.78, (y - 104) * 0.011) : 0
    const change = blend ? Math.max(-Math.min(r, g, b), Math.min(255 - Math.max(r, g, b), sample(y) - y)) : 0
    for (let c = 0; c < 3; c++) {
      const value = sample(dst[i + c])
      dst[i + c] = value + blend * (dst[i + c] + change - value)
    }
  }
}

type InputReader = ((src: number, dst: Float32Array, i: number) => void) & { channels?: Float32Array[] }
type ColorReader = (src: number, dst: Float32Array, i: number, x: number, y: number) => void

// Unclipped linear exposure and WB precede the optional RAW shoulder. The
// soft exposure slider works on display values, as in colorGains().
function makeInput(input: LinearSurface, edit: Edit, rawOnly = false): InputReader {
  // For protected RAW apply linear gains before compressing highlights,
  // even at 1% profile strength. Switching this order at 0% would
  // introduce a discontinuity. Soft EV still acts on the profiled result.
  const { red, green, blue, softGain } = colorParameters(edit)
  const { data, scale, transfer } = input
  const soft = (v: number) => softGain === 1 ? v :
    f(v * Math.sqrt(softGain / (1 + (softGain - 1) * (v / 255) ** 2)))
  const profile = edit.develop?.profile
  if (!rawOnly && profile?.amount) {
    const protectedRaw = needsShoulder(input)
    const values = protectedRaw
      ? { ...edit.values, exposure: edit.softExposure ? 0 : edit.values.exposure }
      : { ...edit.values, exposure: 0, temp: 0, tint: 0 }
    const read = makeInput(input, { ...edit, values }, true)
    const apply = profileStage(profile)
    return (src: number, dst: Float32Array, i: number) => {
      read(src, dst, i)
      apply(dst, i)
      if (protectedRaw) {
        dst[i] = soft(dst[i])
        dst[i + 1] = soft(dst[i + 1])
        dst[i + 2] = soft(dst[i + 2])
        return
      }
      dst[i] = soft(toDisplay(fromDisplay(dst[i]) * red))
      dst[i + 1] = soft(toDisplay(fromDisplay(dst[i + 1]) * green))
      dst[i + 2] = soft(toDisplay(fromDisplay(dst[i + 2]) * blue))
    }
  }
  if (!needsShoulder(input)) {
    const channel = (gain: number) => {
      if (!transfer && gain === 1 && softGain === 1) return display
      const table = new Float32Array(65536)
      // Preserve exact level endpoints before high-gamma finishing curves.
      // Unit gain on sRGB input needs no round trip through linear light.
      if (transfer && gain === 1) {
        for (let i = 0; i < 65536; i++) table[i] = soft(i / 257)
      } else {
        for (let i = 0; i < 65536; i++) {
          const value = transfer ? inverse[i] : i / 65535
          table[i] = soft(toDisplay(f(value * gain)))
        }
      }
      return table
    }
    const r = channel(red)
    const g = green === red ? r : channel(green)
    const b = blue === red ? r : blue === green ? g : channel(blue)
    const read = (src: number, dst: Float32Array, i: number) => {
      dst[i] = r[data[src]]
      dst[i + 1] = g[data[src + 1]]
      dst[i + 2] = b[data[src + 2]]
    }
    return Object.assign(read, { channels: [r, g, b] })
  }
  // Precompute the shoulder only once per possible 16-bit sample. The
  // shared gain still depends on the brightest channel of each pixel.
  const shoulderTable = (multiplier: number) => {
    const gain = new Float32Array(65536)
    const rolled = new Float32Array(65536)
    for (let i = 0; i < 65536; i++) {
      const v = f(i * multiplier * scale / 65535)
      const y = shoulder(v)
      gain[i] = v > 0.48 ? f(y / v) : 1
      rolled[i] = toDisplay(y)
    }
    return { gain, rolled }
  }
  const rt = shoulderTable(red)
  const gt = green === red ? rt : shoulderTable(green)
  const bt = blue === red ? rt : blue === green ? gt : shoulderTable(blue)
  const channel = (v: number, gain: number, rolled: number) =>
    soft(gain === 1 ? rolled : f(0.75 * toDisplay(v * gain) + 0.25 * rolled))
  return (src: number, dst: Float32Array, i: number) => {
    const ri = data[src], gi = data[src + 1], bi = data[src + 2]
    const r = f(ri * red * scale / 65535)
    const g = f(gi * green * scale / 65535)
    const b = f(bi * blue * scale / 65535)
    const gain = r >= g && r >= b ? rt.gain[ri] : g >= b ? gt.gain[gi] : bt.gain[bi]
    dst[i] = channel(r, gain, rt.rolled[ri])
    dst[i + 1] = channel(g, gain, gt.rolled[gi])
    dst[i + 2] = channel(b, gain, bt.rolled[bi])
  }
}

type Mask = (x: number, y: number, r: number, g: number, b: number) => number
function masked(mask: Mask, exposure: number, temp: number, saturation: number, tint = 0, contrast = 0, region = false) {
  const red = f(2 ** (exposure + temp * 0.006 + tint * 0.003))
  const green = f(2 ** (exposure - tint * 0.004))
  const blue = f(2 ** (exposure - temp * (region ? 0.006 : 0.008) + tint * 0.003))
  const k = f(2 ** (contrast / 100)), sat = f(k * (1 + saturation / 100))
  return (dst: Float32Array, i: number, x: number, y: number) => {
    const alpha = mask(x, y, dst[i], dst[i + 1], dst[i + 2])
    if (alpha <= 0) return
    const r = toDisplay(fromDisplay(dst[i]) * red)
    const g = toDisplay(fromDisplay(dst[i + 1]) * green)
    const b = toDisplay(fromDisplay(dst[i + 2]) * blue)
    const lum = luma(r, g, b)
    const tone = 128 + (lum - 128) * k
    dst[i] += alpha * (bound(tone + (r - lum) * sat) - dst[i])
    dst[i + 1] += alpha * (bound(tone + (g - lum) * sat) - dst[i + 1])
    dst[i + 2] += alpha * (bound(tone + (b - lum) * sat) - dst[i + 2])
  }
}

export function inverseTransfer() {
  prepareTransfer()
  return inverse
}

export function semanticTone(map: Raster, layer: RegionLayer, width: number, height: number) {
  prepareTransfer()
  const { w, h } = map
  const weights = layer.custom ? unpack(layer.custom) : regionWeights(map, layer.bits)
  const soft = feather(weights, w, h, Math.round(layer.feather * Math.max(w, h) * 0.00032))
  const get = sampleMap(soft, w, h, width, height)
  const weight = (x: number, y: number) =>
    (layer.invert ? 1 - get(x, y) / 255 : get(x, y) / 255) * layer.opacity / 100
  return masked(weight, layer.exposure, layer.temp, layer.saturation, layer.tint, layer.contrast, true)
}

function maskStages({ local, semantic }: Edit, width: number, height: number) {
  const stages = []
  if (local && (local.exposure || local.temp || local.saturation)) {
    const get = maskFor(width, height, local)
    const weight: Mask = local.invert ? (x, y, r, g, b) => 1 - get(x, y, r, g, b) : get
    stages.push(masked(weight, local.exposure, local.temp, local.saturation))
  }
  if (semantic) {
    for (const layer of semantic.layers) {
      if (!hasRegion(layer)) continue
      stages.push(semanticTone(semantic.map, layer, width, height))
    }
  }
  return stages
}

// An integer crop of a packed source needs no floating-point compositor.
type Grid = { left: number; top: number; width: number; height: number }
function packedCodes(input: LinearSurface, grid: Grid, tables?: Uint16Array[]) {
  const { width, height, left, top } = grid
  const out = new Uint16Array(width * height * 3)
  const src = input.data
  for (let y = 0, j = 0; y < height; y++) {
    const i = ((y + top) * input.width + left) * 3
    if (!tables) {
      out.set(src.subarray(i, i + width * 3), j)
      j += width * 3
      continue
    }
    const [r, g, b] = tables
    for (let p = i; p < i + width * 3; p += 3) {
      out[j++] = r[src[p]]
      out[j++] = g[src[p + 1]]
      out[j++] = b[src[p + 2]]
    }
  }
  return out
}

export function colorPipeline(input: LinearSurface, edit: Edit, width: number, height: number): ColorReader
export function colorPipeline(input: LinearSurface, edit: Edit, width: number, height: number, direct: Grid | undefined): ColorReader | Uint16Array
export function colorPipeline(input: LinearSurface, edit: Edit, width: number, height: number, direct?: Grid) {
  prepareTransfer()
  const a = { ...defaults, ...edit.values }
  const tone = a.shadows || a.highlights || a.contrast || a.whites || a.blacks ? tonalDelta(a) : null
  const sat = 1 + a.saturation / 100, vibrance = a.vibrance / 100
  const vignette = a.vignette * 0.0065, grain = a.grain * 0.0012
  const global = tone || a.saturation || vibrance || vignette || grain || a.sharpness
  const mixer = edit.mixer && buildTable(edit.mixer)
  const curves = edit.curves
  const master = curves?.rgb?.length ? floatCurve(curves.rgb) : null
  const lightCurve = lumaCurve(curves?.luma)
  const single = curves && (master || curves.red?.length || curves.green?.length || curves.blue?.length)
    ? [curves.red, curves.green, curves.blue].map(c => c?.length ? floatCurve(c) : null)
    : null
  const cube = floatLut(edit.lut)
  const masks = maskStages(edit, width, height)
  const simple = !global && !mixer && !cube && !masks.length
  if (direct && simple && !single && !lightCurve && input.transfer && !needsShoulder(input) &&
    !edit.develop?.profile?.amount && !a.temp && !a.tint && !a.exposure) return packedCodes(input, direct)
  if (simple && !single && lightCurve) {
    // With only Luma, avoid a linear → display → linear round trip for
    // every input channel. Protected RAW still goes through its shoulder.
    if (!needsShoulder(input) && !edit.develop?.profile?.amount && !a.temp && !a.tint && !a.exposure) {
      const raw = input.data
      if (input.transfer) return (src: number, dst: Float32Array, i: number) =>
        mapLinearLuma(lightCurve, inverse[raw[src]], inverse[raw[src+1]], inverse[raw[src+2]], dst, i)
      return (src: number, dst: Float32Array, i: number) =>
        mapLinearLuma(lightCurve, f(raw[src]/65535), f(raw[src+1]/65535), f(raw[src+2]/65535), dst, i)
    }
  }
  const read = makeInput(input, edit)
  const applyCurve = (value: number, c: number) => {
    const v = master ? lookup(master, value * 257) : value
    const curve = single?.[c]
    return curve ? lookup(curve, v * 257) : v
  }
  if (simple && !lightCurve) {
    // Only independent inputs expose tables. Shared highlight gains and
    // RAW profiles must still read a complete pixel. Quantize exactly once,
    // after the same FP32 lookups as the stripe path.
    if (direct && read.channels) {
      const tables = read.channels.map((table, c) => {
        const codes = new Uint16Array(table.length)
        for (let i = 0; i < codes.length; i++) codes[i] = Math.round(applyCurve(table[i], c) * 257)
        return codes
      })
      return packedCodes(input, direct, tables)
    }
    if (!single) return read
  }
  let noise = 0x7a61bcd
  // Four neighbouring taps use the original, ungraded image. Their indices
  // are independent of orientation and can safely straddle tile boundaries.
  const raw = input.data, row = input.width * 3
  const original = a.sharpness && (needsShoulder(input) || edit.develop?.profile?.amount)
    ? makeInput(input, { ...edit, values: { ...a, exposure: 0, temp: 0, tint: 0 } })
    : null
  const rgb = new Float32Array(3)
  const gray = (i: number) => {
    if (original) {
      original(i, rgb, 0)
      return luma(rgb[0], rgb[1], rgb[2])
    }
    return input.transfer
      ? luma(raw[i], raw[i + 1], raw[i + 2]) / 257
      : luma(display[raw[i]], display[raw[i + 1]], display[raw[i + 2]])
  }
  return (src: number, dst: Float32Array, i: number, x: number, y: number) => {
    read(src, dst, i)
    if (global) {
      const r = dst[i], g = dst[i + 1], b = dst[i + 2]
      const lum = luma(r, g, b)
      const pos = lum * 16, j = Math.floor(pos)
      let light = tone ? lum + tone[j] + (tone[j + 1] - tone[j]) * (pos - j) : lum
      let saturation = sat
      if (vibrance) saturation *= 1 + vibrance * (1 - (Math.max(r, g, b) - Math.min(r, g, b)) / 255) ** 2
      if (a.sharpness && x && y && x + 1 < width && y + 1 < height) {
        const detail = gray(src) - (gray(src - 3) + gray(src + 3) + gray(src - row) + gray(src + row)) * 0.25
        light += (a.sharpness * 0.018 * detail) / (1 + Math.abs(detail) / 24)
      }
      if (vignette) {
        const d2 = ((2 * y + 1) / height - 1) ** 2 + ((2 * x + 1) / width - 1) ** 2
        const shade = 1 - vignette * d2 * (0.24 + d2 * 0.13)
        light *= shade
        saturation *= shade
      }
      if (grain) {
        noise ^= noise << 13
        noise ^= noise >>> 17
        noise ^= noise << 5
        light += ((noise & 255) - ((noise >>> 8) & 255)) * grain
      }
      dst[i] = bound(light + (r - lum) * saturation)
      dst[i + 1] = bound(light + (g - lum) * saturation)
      dst[i + 2] = bound(light + (b - lum) * saturation)
    }
    if (mixer) {
      mixPixel(dst, i, mixer, true)
      // HSL subtraction at full saturation can yield a tiny negative.
      // Keep it out of curve and linear-light lookups even without Luma.
      dst[i] = bound(dst[i])
      dst[i + 1] = bound(dst[i + 1])
      dst[i + 2] = bound(dst[i + 2])
    }
    if (single) {
      for (let c = 0; c < 3; c++) dst[i + c] = applyCurve(dst[i + c], c)
    }
    if (lightCurve) mapLuma(lightCurve, dst[i], dst[i + 1], dst[i + 2], dst, i)
    if (cube) cube(dst, i)
    for (let m = 0; m < masks.length; m++) masks[m](dst, i, x, y)
  }
}
