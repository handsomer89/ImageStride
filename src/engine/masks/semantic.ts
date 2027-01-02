import { gains } from '../imaging.ts'
import { pack, sampleMap, transformMap, unpack, type Raster } from './raster.ts'
import { paint, type BrushStroke } from './brush.ts'
import { retouchRegion } from './localRetouch.ts'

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
export const localRetouchLabels = {
  hairTexture: '发丝质感',
  hairGloss: '头发光泽',
  bodySmooth: '身体磨皮',
  bodyEven: '身体匀肤',
  bodyBright: '身体提亮',
}
export type LocalRetouchKey = keyof typeof localRetouchLabels
export const localRetouchKeys = Object.keys(localRetouchLabels) as LocalRetouchKey[]
export type LocalRetouch = Partial<Record<LocalRetouchKey, number>>
export type RegionSettings = RegionTones & LocalRetouch & { bits: number; invert: boolean; enabled: boolean }
export type RegionLayer = RegionSettings & { custom?: Raster }
export type SemanticEdit = { map: Raster; layers: RegionLayer[] }
export type Overlay =
  | boolean
  | {
      layer:
        | number
        | 'background'
        | 'garment'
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
export const effectiveTargets = (s: Pick<RegionSettings, 'bits' | 'invert'>) =>
  s.invert ? 63 ^ s.bits : s.bits
export const hairKeys = ['hairTexture', 'hairGloss'] as const
export const bodyKeys = ['bodySmooth', 'bodyEven', 'bodyBright'] as const
export const naturalRegions = [
  { name: '自然亮发', bits: 2, values: { hairTexture: 36, hairGloss: 31 } },
  { name: '身体柔肤', bits: 4, values: { bodySmooth: 34, bodyEven: 36, bodyBright: 12 } },
] as const
export type NaturalRegion = (typeof naturalRegions)[number]
export function hasLocalRetouch(p: RegionSettings, bits: 2 | 4) {
  return !!(effectiveTargets(p) & bits) && (bits === 2 ? hairKeys : bodyKeys).some((key) => !!p[key])
}
export function trimRetouch(layer: RegionLayer) {
  const next = { ...layer }
  const targets = effectiveTargets(layer)
  if (!(targets & 2)) for (const key of hairKeys) delete next[key]
  if (!(targets & 4)) for (const key of bodyKeys) delete next[key]
  return next
}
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
  return trimRetouch(settings)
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
export const hasTone = (p: RegionSettings) => !!(p.exposure || p.temp || p.tint || p.contrast || p.saturation)
export const hasRegion = (p: RegionSettings) =>
  p.enabled && p.opacity > 0 && (hasTone(p) || hasLocalRetouch(p, 2) || hasLocalRetouch(p, 4))

// Reuse an existing single-target adjustment. Never duplicate it on repeated
// clicks, reassign a painted area, or silently overwrite a different effect.
export function quickRegion(layers: RegionLayer[], selected: number, style: NaturalRegion) {
  const current = layers[selected]
  const matches = (l: RegionLayer) => l.bits === style.bits && !l.invert
  let index = current && matches(current) ? selected : layers.findIndex(matches)
  const found = index >= 0 ? layers[index] : undefined
  const next = layers.slice()
  if (index < 0) {
    const unused =
      current &&
      !current.custom &&
      !current.invert &&
      current.bits === defaultRegion.bits &&
      current.enabled &&
      current.opacity === 100 &&
      !current.feather &&
      !hasRegion(current)
    index = unused ? selected : layers.length
    if (index >= 8) return
  }
  next[index] = {
    ...(found ?? defaultRegion),
    enabled: true,
    bits: style.bits,
    opacity: found?.opacity || 100,
    ...style.values,
  }
  return { layers: next, index }
}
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
export function startPartialRegion({ w, h }: Raster, layer: RegionLayer): RegionLayer {
  const data = new Uint8Array(w * h)
  if (layer.invert) data.fill(255)
  return { ...layer, custom: pack(w, h, 1, data) }
}
export function feather(data: Uint8Array, w: number, h: number, r: number) {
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
// Feather inwards for retouching. On a combined layer only the matching
// class receives texture corrections. Single-class brush additions can fill
// missed edges on the background, but cannot paint across other subjects.
export function retouchMask(map: Raster, layer: RegionLayer, target: 2 | 4, weights: Uint8Array, soft: Uint8Array) {
  const direct = effectiveTargets(layer) === target
  if (direct && !layer.custom && !layer.invert && soft === weights) return weights
  const allowed = direct ? undefined : regionWeights(map, target)
  const protectedClasses = direct && layer.custom ? regionWeights(map, 63 ^ (1 | target)) : undefined
  const alpha = new Uint8Array(weights.length)
  for (let i = 0; i < alpha.length; i++) {
    const selected = layer.invert ? 255 - Math.max(weights[i], soft[i]) : Math.min(weights[i], soft[i])
    alpha[i] = Math.min(selected, allowed?.[i] ?? 255, 255 - (protectedClasses?.[i] ?? 0))
  }
  return alpha
}
export function hasRetouchArea(map: Raster, layer: RegionLayer) {
  const target = effectiveTargets(layer)
  if (target !== 2 && target !== 4) return true
  const weights = layer.custom ? unpack(layer.custom) : regionWeights(map, layer.bits)
  return retouchMask(map, layer, target, weights, weights).some((v) => v >= 128)
}
export function applySemantic(input: ImageData, edit: SemanticEdit, show = -1, domain?: import('../nativeWindow.ts').Domain) {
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
    const soft = feather(weights, w, h, Math.round(layer.feather * Math.max(w, h) * 0.00032))
    let selected: Uint8Array | undefined
    for (const target of [2, 4] as const) {
      if (!hasLocalRetouch(layer, target)) continue
      const alpha = retouchMask(edit.map, layer, target, weights, soft)
      if (overlay && !hasTone(layer) && effectiveTargets(layer) === target) selected = alpha
      if (layer.enabled && layer.opacity > 0) retouchRegion(result, layer, target, alpha, w, h)
    }
    if (!overlay && !hasTone(layer)) continue
    const get = sampleMap(selected ?? soft, w, h, domain?.width ?? width, domain?.height ?? height)
    const red = gains(layer.exposure + 0.006 * layer.temp + 0.003 * layer.tint)
    const green = gains(layer.exposure - 0.004 * layer.tint)
    const blue = gains(layer.exposure - 0.006 * layer.temp + 0.003 * layer.tint)
    const contrast = 2 ** (layer.contrast / 100),
      saturation = 1 + layer.saturation / 100
    const strength = layer.enabled && hasTone(layer) ? layer.opacity / 100 : 0
    const dst = result.data
    for (let y = 0, i = 0; y < height; y++) {
      for (let x = 0; x < width; x++, i += 4) {
        let m = get(x + (domain?.x ?? 0), y + (domain?.y ?? 0)) / 255
        if (!selected && layer.invert) m = 1 - m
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
