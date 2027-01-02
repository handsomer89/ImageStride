import { fromDisplay, toDisplay, inverse, lookup, prepareTransfer } from '../srgb.ts'
import { lumaCurve, mapLuma, mapLinearLuma } from '../luma.ts'
export { fromDisplay, toDisplay } from '../srgb.ts'
import type { Edit } from '../../core/model.ts'
import { rawReader } from '../../../desktop/raw/highlights.mjs'
import { defaults, tonalDelta } from '../imaging.ts'
import { floatCurve } from '../curves.ts'
import { floatLut } from '../lut.ts'
import { buildTable, mixPixel } from '../mixer.ts'
import { maskFor } from '../localAdjust.ts'
import { feather, hasRegion, regionWeights, type RegionLayer } from '../masks/semantic.ts'
import { sampleMap, unpack, type Raster } from '../masks/raster.ts'
import type { LinearSurface } from './surface.ts'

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
type InputReader = ((src: number, dst: Float32Array, i: number) => void) & { channels?: Float32Array[] }
type ColorReader = (src: number, dst: Float32Array, i: number, x: number, y: number) => void

// RAW and sRGB share the complete pipeline after input conversion.
function makeInput(input: LinearSurface, edit: Edit): InputReader {
  const gains = colorParameters(edit)
  const { data, scale, transfer } = input
  if (!transfer) return rawReader(data, scale, gains)

  const { red, green, blue, softGain } = gains
  const channel = (gain: number) => {
    const table = new Float32Array(65536)
    for (let i = 0; i < table.length; i++) {
      const v = gain === 1 ? i / 257 : toDisplay(f(inverse[i] * gain))
      table[i] = softGain === 1 ? v : v * Math.sqrt(softGain / (1 + (softGain - 1) * (v / 255) ** 2))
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
  if (simple && !single && input.transfer && !a.temp && !a.tint && !a.exposure) {
    if (direct && !lightCurve) return packedCodes(input, direct)
    if (lightCurve) {
      const raw = input.data
      return (src: number, dst: Float32Array, i: number) =>
        mapLinearLuma(lightCurve, inverse[raw[src]], inverse[raw[src+1]], inverse[raw[src+2]], dst, i)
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
    // RAW white balance must still read a complete pixel. Quantize exactly once,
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
  const original = a.sharpness && !input.transfer
    ? makeInput(input, { ...edit, values: { ...a, exposure: 0, temp: 0, tint: 0 } })
    : null
  const rgb = new Float32Array(3)
  const gray = (i: number) => {
    if (original) {
      original(i, rgb, 0)
      return luma(rgb[0], rgb[1], rgb[2])
    }
    return luma(raw[i], raw[i + 1], raw[i + 2]) / 257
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
