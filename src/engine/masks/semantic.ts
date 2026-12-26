import { gains } from '../imaging.ts'
import { pack, sampleMap, transformMap, unpack, type Raster } from './raster.ts'
import { paint, type BrushStroke } from './brush.ts'

export const targets = [
  ['人物', 62],
  ['全部皮肤', 12],
  ['面部皮肤', 8],
  ['身体皮肤', 4],
  ['头发', 2],
  ['衣服', 16],
  ['配饰', 32],
  ['背景', 1],
] as const
export const adjustments = {
  exposure: 0,
  temp: 0,
  tint: 0,
  contrast: 0,
  saturation: 0,
  opacity: 100,
  feather: 0,
}
export type RegionTones = typeof adjustments
export type RegionSettings = RegionTones & { bits: number; invert: boolean; enabled: boolean }
export type RegionLayer = RegionSettings & { custom?: Raster }
export type SemanticEdit = { map: Raster; layers: RegionLayer[] }
export type Overlay =
  | boolean
  | {
      layer:
        | number
        | 'background'
        | 'guard'
        | 'freeze'
        | 'focus'
        | 'depth'
        | 'clipping'
        | 'edges'
        | 'shadows'
        | 'highlights'
    }
export const defaultRegion: RegionSettings = { ...adjustments, bits: 62, invert: false, enabled: true }
export function targetName(bits: number) {
  const name = targets.find((t) => t[1] === bits)
  if (name) return name[0]
  return targets
    .slice(2)
    .filter(([, bit]) => bit & bits)
    .map(([title]) => title)
    .join(' + ')
}
export function regionConfig(layer: RegionLayer): RegionSettings {
  const { custom: _, ...settings } = layer
  return settings
}
export function scaleRegions(layers: RegionSettings[] | undefined, percent: number) {
  return layers?.map((layer) => ({ ...layer, opacity: Math.round((layer.opacity * percent) / 100) }))
}
export function transformSemantic(edit: SemanticEdit, rotate: boolean) {
  return {
    map: transformMap(edit.map, rotate),
    layers: edit.layers.map((l) => (l.custom ? { ...l, custom: transformMap(l.custom, rotate) } : l)),
  }
}
export const hasRegion = (p: RegionSettings) =>
  p.enabled && p.opacity > 0 && !!(p.exposure || p.temp || p.tint || p.contrast || p.saturation)
export function regionWeights(map: Raster, bits: number) {
  const raw = unpack(map),
    n = map.w * map.h,
    alpha = new Uint8Array(n)
  for (let i = 0; i < n; i++) {
    const a = Math.floor(raw[i] / 6),
      b = raw[i] % 6
    alpha[i] = (bits & (1 << a) ? raw[n + i] : 0) + (bits & (1 << b) ? 255 - raw[n + i] : 0)
  }
  return alpha
}
export function paintRegion(edit: SemanticEdit, index: number, stroke: BrushStroke): SemanticEdit {
  const { w, h } = edit.map
  return {
    ...edit,
    layers: edit.layers.map((layer, i) => {
      if (i !== index) return layer
      const bytes = layer.custom ? unpack(layer.custom).slice() : regionWeights(edit.map, layer.bits)
      const mode = layer.invert ? (stroke.mode === 'add' ? 'remove' : 'add') : stroke.mode
      return { ...layer, custom: pack(w, h, 1, paint(bytes, w, h, { ...stroke, mode })) }
    }),
  }
}
function feather(data: Uint8Array, w: number, h: number, r: number) {
  if (!r) return data
  const out = new Uint8Array(w * h),
    tmp = new Uint8Array(w * h)
  function pass(input: Uint8Array, output: Uint8Array, lines: number, len: number, a: number, b: number) {
    for (let line = 0; line < lines; line++) {
      const base = line * a
      let sum = 0
      for (let j = -r; j < len; j++) {
        if (j + r < len) sum += input[base + (j + r) * b]
        if (j > r) sum -= input[base + (j - r - 1) * b]
        if (j >= 0)
          output[base + j * b] = Math.round(sum / (Math.min(len - 1, j + r) - Math.max(0, j - r) + 1))
      }
    }
  }
  pass(data, tmp, h, w, w, 1)
  pass(tmp, out, w, h, 1, w)
  return out
}
const bounded = (n: number) => (n < 0 ? 0 : n > 255 ? 255 : n)
export function applySemantic(input: ImageData, edit: SemanticEdit, show = -1) {
  const { width, height } = input
  let result = input
  const { w, h } = edit.map
  for (const [index, layer] of edit.layers.entries()) {
    const overlay = index === show
    if (!overlay && !hasRegion(layer)) continue
    if (result === input) {
      result = new ImageData(width, height)
      result.data.set(input.data)
    }
    const weights = layer.custom ? unpack(layer.custom) : regionWeights(edit.map, layer.bits)
    const get = sampleMap(
      feather(weights, w, h, Math.round(layer.feather * Math.max(w, h) * 0.00032)),
      w,
      h,
      width,
      height,
    )
    const red = gains(layer.exposure + 0.006 * layer.temp + 0.003 * layer.tint)
    const green = gains(layer.exposure - 0.004 * layer.tint)
    const blue = gains(layer.exposure - 0.006 * layer.temp + 0.003 * layer.tint)
    const contrast = 2 ** (layer.contrast / 100),
      saturation = 1 + layer.saturation / 100
    const strength = layer.enabled ? layer.opacity / 100 : 0
    const dst = result.data
    for (let y = 0, i = 0; y < height; y++) {
      for (let x = 0; x < width; x++, i += 4) {
        let m = get(x, y) / 255
        if (layer.invert) m = 1 - m
        if (m <= 0 || !dst[i + 3]) continue
        if (strength) {
          const r = red[dst[i]],
            g = green[dst[i + 1]],
            b = blue[dst[i + 2]]
          const lum = 0.299 * r + 0.587 * g + 0.114 * b
          const tone = 128 + (lum - 128) * contrast
          const gain = contrast * saturation,
            alpha = m * strength
          dst[i] += alpha * (bounded(tone + (r - lum) * gain) - dst[i])
          dst[i + 1] += alpha * (bounded(tone + (g - lum) * gain) - dst[i + 1])
          dst[i + 2] += alpha * (bounded(tone + (b - lum) * gain) - dst[i + 2])
        }
        if (overlay) {
          const a = 0.5 * m
          dst[i] += a * (255 - dst[i])
          dst[i + 1] += a * (45 - dst[i + 1])
          dst[i + 2] += a * (61 - dst[i + 2])
        }
      }
    }
  }
  return result
}
