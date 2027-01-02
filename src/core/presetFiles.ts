import { keys, type Key, type Preset } from './model.ts'
import { hasSingleLeft, presetRegionLimit } from './presets/sections.ts'
import { validCropRatio } from './presets/cropRatio.ts'
import { validPreview } from './presets/preview.ts'
import { normalizeKeywords } from './presets/keywords.ts'
import { channels, type CurvePoint } from '../engine/curves.ts'
import { portraitKeys, skinKeys, type PortraitKey } from '../engine/portrait/types.ts'
import { validLut, type LutEdit } from '../engine/lut.ts'

import { stripRawSettings, validDevelop, developDefaults, adjustRange, type DevelopKey } from '../engine/develop/settings.ts'
import { validLens } from '../engine/depth/lens.ts'
import { validLighting } from '../engine/lighting/settings.ts'
import { validFinish } from '../engine/finishing/settings.ts'
import { garmentKeys, validGarment } from '../engine/garment/settings.ts'
import { localRetouchKeys } from '../engine/masks/semantic.ts'
import { isMatteQuality } from '../engine/masks/cutout.ts'
import { readFinishXmp } from '../engine/finishing/xmp.ts'

export const presetFileLimit = 1024 * 1024
export const presetFileVersion = 2
export type ImportedPreset = { preset: Preset; xmp: boolean; skipped: string[]; notes: string[] }
const positive: Key[] = ['sharpness', 'vignette', 'grain', 'smooth', 'even', 'brighten']

function requireValue(ok: unknown, message = '预设格式无效'): asserts ok {
  if (!ok) throw Error(message)
}
function object(value: unknown, fields: readonly string[]) {
  requireValue(
    value &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      Object.getPrototypeOf(value) === Object.prototype,
  )
  requireValue(
    Object.keys(value).every((key) => fields.includes(key)),
    '预设含有未支持的字段',
  )
  return value as Record<string, unknown>
}
function number(value: unknown, min: number, max = 100, precision = 1) {
  requireValue(
    typeof value === 'number' &&
      Number.isFinite(value) &&
      value >= min &&
      value <= max &&
      Math.abs(value * precision - Math.round(value * precision)) < 1e-8,
    '预设数值或精度超出范围',
  )
  return value
}
function safeName(name: unknown, max: number): name is string {
  return (
    typeof name === 'string' &&
    name.trim().length > 0 &&
    name.length <= max &&
    !/[\x00-\x1f\x7f-\x9f<>\\/:|?*"\u202a-\u202e\u2066-\u2069]|\bwww\./i.test(name)
  )
}
function curve(value: unknown) {
  requireValue(Array.isArray(value) && value.length >= 2 && value.length <= 256, '曲线需要 2–256 个控制点')
  let previous = -1
  for (const item of value) {
    requireValue(Array.isArray(item) && item.length === 2, '曲线控制点格式无效')
    previous = number(item[0], previous + 1, 255)
    number(item[1], 0, 255)
  }
  return value as CurvePoint[]
}

// Both directions pass through the same whitelist. Never serialize an Edit or
// keep optional project references, original image metadata or model outputs.
function validate(value: unknown): Preset {
  const p = object(value, [
    'name',
    'values',
    'preview',
    'keywords',
    'cropRatio',
    'softExposure',
    'mixer',
    'curves',
    'portrait',
    'independentSides',
    'repair',
    'complexion',
    'garment',
    'semantic',
    'background',
    'lut',
    'detail',
    'develop',
    'guard',
    'lighting',
    'lens',
    'finish',
  ])
  requireValue(safeName(p.name, 20), '请使用 1–20 字且不含路径或链接的预设名')
  const values = object(p.values, keys)
  if (p.cropRatio !== undefined) requireValue(validCropRatio(p.cropRatio), '裁剪比例无效')
  if (p.softExposure !== undefined)
    requireValue(
      typeof p.softExposure === 'boolean' && values.exposure !== undefined,
      '曝光方式需要有效的曝光参数',
    )
  for (const [k, v] of Object.entries(values)) {
    if (k === 'exposure') number(v, -5, 5, 100)
    else number(v, positive.includes(k as Key) ? 0 : -100)
  }
  if (p.mixer !== undefined) {
    requireValue(Array.isArray(p.mixer) && p.mixer.length === 8, 'HSL 需要八组颜色')
    for (const m of p.mixer) {
      const { hue, sat, lum } = object(m, ['hue', 'sat', 'lum'])
      for (const field of [hue, sat, lum]) number(field, -100)
    }
  }
  if (p.curves !== undefined) {
    const curves = object(p.curves, channels)
    requireValue(Object.keys(curves).length > 0, '曲线为空')
    Object.values(curves).forEach(curve)
  }
  if (p.portrait !== undefined) {
    const portrait = object(p.portrait, portraitKeys)
    requireValue(Object.keys(portrait).length > 0, '人像参数为空')
    for (const [key, v] of Object.entries(portrait))
      number(v, skinKeys.includes(key as PortraitKey) && key !== 'highFrequency' ? 0 : -100)
  }
  if (p.independentSides !== undefined)
    requireValue(
      p.independentSides === true && hasSingleLeft(p.portrait as Preset['portrait']),
      '单侧标记需要独立的左侧参数',
    )
  if (p.repair !== undefined) {
    const { mode, protect } = object(p.repair, ['mode', 'protect'])
    requireValue(
      (mode === 'classic' || mode === 'neural' || mode === 'hybrid') && typeof protect === 'boolean',
    )
    requireValue(
      p.portrait && (Object.hasOwn(p.portrait, 'acne') || Object.hasOwn(p.portrait, 'spots')),
      '祛瑕模式需要祛痘或祛斑参数',
    )
  }
  if (p.complexion !== undefined) {
    const { strength, texture } = object(p.complexion, ['strength', 'texture'])
    number(strength, 0)
    number(texture, 0)
  }
  if (p.garment !== undefined) {
    const garment = object(p.garment, [...garmentKeys, 'range'])
    requireValue(
      validGarment(garment) && garmentKeys.some((k) => k !== 'dyeHue' && garment[k] !== undefined),
      '衣物参数无效',
    )
  }
  if (p.semantic !== undefined) {
    requireValue(Array.isArray(p.semantic) && p.semantic.length > 0 && p.semantic.length <= presetRegionLimit)
    for (const value of p.semantic) {
      const layer = object(value, [
        'bits',
        'invert',
        'enabled',
        'exposure',
        'temp',
        'tint',
        'contrast',
        'saturation',
        'opacity',
        'feather',
        ...localRetouchKeys,
      ])
      number(layer.bits, 1, 63)
      requireValue(typeof layer.invert === 'boolean' && typeof layer.enabled === 'boolean')
      number(layer.exposure, -5, 5, 100)
      for (const k of ['temp', 'tint', 'contrast', 'saturation']) number(layer[k], -100)
      for (const k of ['opacity', 'feather']) number(layer[k], 0)
      for (const k of localRetouchKeys) if (layer[k] !== undefined) number(layer[k], 0)
    }
  }
  if (p.background !== undefined) {
    const bg = object(p.background, [
      'quality',
      'mode',
      'color',
      'second',
      'angle',
      'edge',
      'softness',
      'clean',
      'blur',
    ])
    requireValue(isMatteQuality(bg.quality))
    requireValue(
      typeof bg.mode === 'string' && ['solid', 'gradient', 'transparent', 'blur'].includes(bg.mode),
    )
    for (const color of [bg.color, bg.second])
      requireValue(typeof color === 'string' && /^#[0-9a-f]{6}$/i.test(color))
    number(bg.angle, -180, 180)
    number(bg.edge, -100)
    for (const k of ['softness', 'clean', 'blur']) number(bg[k], 0)
  }
  if (p.detail !== undefined) {
    const { strength, regions, model } = object(p.detail, ['strength', 'regions', 'model'])
    requireValue(model === undefined || model === 'detail' || model === 'quick' || model === 'bicubic')
    if (model === 'bicubic') requireValue(strength === 0 && regions === undefined)
    number(strength, 0)
    if (regions !== undefined) {
      const { face, body, background } = object(regions, ['face', 'body', 'background'])
      for (const n of [face, body, background]) number(n, 0)
    }
  }
  stripRawSettings(p)
  if (p.develop !== undefined) requireValue(validDevelop(p.develop), '调色细节参数无效')
  if (p.guard !== undefined) {
    const { enabled, manual, quality, range, strength } = object(p.guard, [
      'enabled',
      'manual',
      'quality',
      'range',
      'strength',
    ])
    requireValue(
      typeof enabled === 'boolean' &&
        typeof manual === 'boolean' &&
        isMatteQuality(quality),
    )
    if (range !== undefined) number(range, -100)
    number(strength, 0)
  }
  if (p.lens !== undefined) requireValue(validLens(p.lens), '镜头参数无效')
  if (p.finish !== undefined) requireValue(validFinish(p.finish), '后调色参数无效')
  if (p.lighting !== undefined) requireValue(validLighting(p.lighting), '灯光参数无效')
  if (p.lut !== undefined) {
    const lut = object(p.lut, ['name', 'data', 'size', 'sourceSize', 'strength', 'enabled'])
    requireValue(
      safeName(lut.name, 80) && typeof lut.data === 'string' && /^cube1\.[a-z0-9+/]+={0,2}$/i.test(lut.data),
      '滤镜数据无效',
    )
    number(lut.strength, 0)
    if (lut.sourceSize !== undefined) requireValue(Math.min(33, number(lut.sourceSize, 2, 65)) === lut.size)
    requireValue(validLut(lut as LutEdit), '滤镜已损坏')
  }
  requireValue(
    Object.keys(values).length ||
      p.cropRatio ||
      p.mixer ||
      p.curves ||
      p.portrait ||
      p.complexion ||
      p.garment ||
      p.semantic ||
      p.background ||
      p.detail ||
      p.develop ||
      p.finish ||
      p.guard ||
      p.lighting ||
      p.lens ||
      p.lut,
    '预设里没有可用的调整项',
  )
  // The illustration is optional and never makes an empty recipe usable.
  if (p.preview !== undefined && !validPreview(p.preview)) delete p.preview
  if (p.keywords !== undefined) p.keywords = normalizeKeywords(p.keywords)
  return p as Preset
}

// Local-only attribution and library IDs are not exchange fields. Preview
// data is optional and checked separately, only when the shelf displays it.
export function checkStoredPreset(preset: Preset) {
  requireValue(!!preset && typeof preset === 'object' && !Array.isArray(preset))
  requireValue(preset.keywords === undefined ||
    (Array.isArray(preset.keywords) && preset.keywords.every(key => typeof key === 'string')))
  const { hubCode, preview: _preview, ...recipe } = preset
  requireValue(hubCode === undefined || typeof hubCode === 'string')
  if (recipe.lut) {
    const { libraryId, ...lut } = recipe.lut
    requireValue(libraryId === undefined || typeof libraryId === 'string')
    recipe.lut = lut
  }
  validate(recipe)
}

export function serializePreset(preset: Preset) {
  const { hubCode: _localCode, ...clean } = preset
  if (preset.lut) {
    const { libraryId: _local, ...lut } = preset.lut
    clean.lut = lut
  }
  const text = JSON.stringify({ format: 'ImageStride', version: presetFileVersion, preset: validate(clean) }, null, 2)
  requireValue(new TextEncoder().encode(text).length <= presetFileLimit, '预设超过 1 MiB')
  return text
}

export function presetFileName(preset: Preset) {
  const name = preset.name
    .trim()
    .replace(/[^\p{L}\p{N}_-]+/gu, '-')
    .slice(0, 40)
  return 'ImageStride-' + (name || 'preset') + '.islook'
}

function parseNative(text: string): ImportedPreset {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    throw Error('无法解析 ISLOOK 文件')
  }
  const packet = object(raw, ['format', 'version', 'preset'])
  requireValue(packet.format === 'ImageStride' && packet.version === presetFileVersion, '不支持这个 ISLOOK 版本')
  return { preset: validate(packet.preset), xmp: false, skipped: [], notes: [] }
}

const crs = 'http://ns.adobe.com/camera-raw-settings/1.0/'
// Only the four Camera Raw point-curve keys have a portable mapping.
// Keep this list separate from native channels for both import and export.
export const xmpCurveChannels = [
  ['rgb', ''],
  ['red', 'Red'],
  ['green', 'Green'],
  ['blue', 'Blue'],
] as const
const rdf = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#'
const xml = 'http://www.w3.org/XML/1998/namespace'
type Name = { uri: string; key: string }
type Element = Name & { attrs: (Name & { value: string })[]; children: Element[]; text: string }

function xmlText(text: string) {
  const named: Record<string, string> = {
    '&amp;': '&',
    '&lt;': '<',
    '&gt;': '>',
    '&quot;': '"',
    '&apos;': "'",
  }
  const result = text.replace(/&(?:amp|lt|gt|quot|apos|#(?:\d{1,7}|x[0-9a-fA-F]{1,6}));|&/g, (s) => {
    if (named[s]) return named[s]
    requireValue(s !== '&', '不支持自定义 XML 实体')
    const n = s[2] === 'x' ? parseInt(s.slice(3, -1), 16) : Number(s.slice(2, -1))
    requireValue(n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff))
    return String.fromCodePoint(n)
  })
  requireValue(
    !/[\0-\x08\x0b\x0c\x0e-\x1f]|(?:javascript|vbscript)\s*:|<\s*\/?\s*(?:script|svg|iframe)\b/i.test(result),
    '预设含有不安全内容',
  )
  return result
}

// A bounded XML subset. No DOM, entity expansion, processing of external data
// or code execution. Only qualified Camera Raw fields in RDF descriptions
// are read. Nested correction masks cannot override global settings.
function xmlRoot(text: string) {
  const stack: { raw: string; names: Record<string, string>; el: Element }[] = []
  const nameToken = /[a-zA-Z_][\w.-]*(?::[a-zA-Z_][\w.-]*)?/y
  const attribute = /([a-zA-Z_][\w.-]*(?::[a-zA-Z_][\w.-]*)?)\s*=\s*(?:"([^"<]*)"|'([^'<]*)')/y
  let root: Element | undefined
  let index = 0,
    nodes = 0,
    attrs = 0
  while (index < text.length) {
    const parent = stack.at(-1)
    if (text[index] !== '<') {
      const end = text.indexOf('<', index)
      const chunk = xmlText(text.slice(index, end < 0 ? text.length : end))
      if (parent) parent.el.text += chunk
      else requireValue(!chunk.trim(), 'XML 结构无效')
      index = end < 0 ? text.length : end
      continue
    }
    if (text.startsWith('<!--', index)) {
      const end = text.indexOf('-->', index + 4)
      requireValue(end >= 0 && !text.slice(index + 4, end).includes('--'), 'XML 注释无效')
      index = end + 3
      continue
    }
    if (text.startsWith('<?', index)) {
      const end = text.indexOf('?>', index + 2)
      requireValue(
        end >= 0 && !parent && /^(?:xml|xpacket)\s[^<>]*$/.test(text.slice(index + 2, end)),
        '不支持此 XML 处理指令',
      )
      index = end + 2
      continue
    }
    requireValue(!text.startsWith('<!', index), '不支持 XML DTD、实体声明或 CDATA')
    const closing = text[index + 1] === '/'
    nameToken.lastIndex = index + (closing ? 2 : 1)
    const raw = nameToken.exec(text)?.[0]
    requireValue(raw && raw.length <= 120, 'XML 标签无效')
    index = nameToken.lastIndex
    if (closing) {
      while (/\s/.test(text[index])) index++
      requireValue(parent?.raw === raw && text[index++] === '>', 'XML 标签不匹配')
      stack.pop()
      continue
    }
    requireValue(++nodes <= 4096 && stack.length < 32, 'XMP 层级或项目过多')
    const names: Record<string, string> = Object.create(parent?.names ?? null)
    if (!parent) names.xml = xml
    const rawAttrs = new Map<string, string>()
    for (;;) {
      const start = index
      while (/\s/.test(text[index])) index++
      if (text[index] === '>' || text.startsWith('/>', index)) break
      attribute.lastIndex = index
      const pair = attribute.exec(text)
      requireValue(
        index > start && pair && pair[1].length <= 120 && !rawAttrs.has(pair[1]) && ++attrs <= 8192,
        'XMP 属性无效或重复',
      )
      const field = pair[1],
        value = xmlText(pair[2] ?? pair[3])
      rawAttrs.set(field, value)
      if (field === 'xmlns' || field.startsWith('xmlns:')) names[field.slice(6)] = value
      index = attribute.lastIndex
    }
    function qualified(name: string, attr = false): Name {
      const split = name.indexOf(':')
      const key = name.slice(split + 1)
      const uri = split < 0 ? (attr ? '' : (names[''] ?? '')) : names[name.slice(0, split)]
      requireValue(uri !== undefined, 'XMP 缺少命名空间')
      requireValue(
        !/^(?:script|style|iframe|object|embed|svg|img|link|include)$/i.test(key) &&
          (!attr || !/^(?:href|src|on[a-z]+)$/i.test(key)),
        '预设含有不安全标签或属性',
      )
      return { uri, key }
    }
    const el: Element = { ...qualified(raw), attrs: [], children: [], text: '' }
    for (const [name, value] of rawAttrs)
      if (name !== 'xmlns' && !name.startsWith('xmlns:')) el.attrs.push({ ...qualified(name, true), value })
    if (parent) parent.el.children.push(el)
    else {
      requireValue(!root, 'XMP 含有多个根节点')
      root = el
    }
    if (text[index] === '/') index += 2
    else {
      stack.push({ raw, names, el })
      index++
    }
  }
  requireValue(root && !stack.length, 'XMP 结构不完整')
  return root
}

function is(element: Element, uri: string, key: string) {
  return element.uri === uri && element.key === key
}
type XmpValue = Element | string
function scalar(field: XmpValue) {
  if (typeof field === 'string') return field.trim()
  requireValue(field.children.length === 0, 'XMP 基础参数格式异常')
  return field.text.trim()
}
function caption(name: XmpValue | undefined, path: string) {
  let text = ''
  if (name !== undefined) {
    if (typeof name !== 'string' && name.children.length) {
      const group = name.children.find((item) => is(item, rdf, 'Alt'))
      const options = group?.children.filter((item) => is(item, rdf, 'li')) ?? []
      const preferred = options.find((item) =>
        item.attrs.some((a) => a.uri === xml && a.key === 'lang' && a.value === 'x-default'),
      )
      text = scalar(preferred ?? options[0] ?? '')
    } else text = scalar(name)
  }
  const base = (path.split(/[\\/]/).pop() ?? '').replace(/\.xmp$/i, '')
  for (const candidate of [text, base]) {
    if (safeName(candidate, 512)) return trimName(candidate.trim(), 20)
  }
  return '导入预设'
}
function trimName(name: string, length: number) {
  return name
    .slice(0, length)
    .replace(/[\ud800-\udbff]$/, '')
    .trim()
}

function readFields(root: Element) {
  const tree = is(root, 'adobe:ns:meta/', 'xmpmeta')
    ? root.children.find((item) => is(item, rdf, 'RDF'))
    : root
  requireValue(tree && (is(tree, rdf, 'RDF') || is(tree, rdf, 'Description')), '缺少 XMP RDF 内容')
  const descriptions = is(tree, rdf, 'Description')
    ? [tree]
    : tree.children.filter((item) => is(item, rdf, 'Description'))
  const fields = new Map<string, XmpValue>()
  function add(key: string, value: XmpValue) {
    // Exported sidecars can repeat harmless metadata across descriptions.
    if (
      /^(?:Version|UUID|ProcessVersion|Group|ShortName|SortName|Description|Supports.*|Copyright|ContactInfo|Cluster|HasSettings|HasCrop|AlreadyApplied|PresetType|RawFileName|CameraProfileDigest)$/.test(
        key,
      )
    )
      return
    requireValue(!fields.has(key), 'XMP 中有重复的 Camera Raw 参数')
    fields.set(key, value)
  }
  for (const d of descriptions) {
    for (const item of d.attrs) if (item.uri === crs) add(item.key, item.value)
    for (const item of d.children) if (item.uri === crs) add(item.key, item)
  }
  return fields
}

const colors = ['Red', 'Orange', 'Yellow', 'Green', 'Aqua', 'Blue', 'Purple', 'Magenta']
function parseXmp(text: string, filename: string): ImportedPreset {
  const fields = readFields(xmlRoot(text))
  const notes = new Set<string>()
  function take(key: string) {
    const value = fields.get(key)
    fields.delete(key)
    return value
  }
  const preset: Preset = { name: caption(take('Name'), filename), values: {} }
  function numeric(...names: string[]) {
    const values = names.map(take)
    const first = values.find((s) => s !== undefined)
    if (first === undefined) return
    const raw = scalar(first)
    requireValue(
      raw.length <= 64 &&
        /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(raw) &&
        Number.isFinite(Number(raw)),
      'XMP 数值格式错误 · ' + names[0],
    )
    return Number(raw)
  }
  function fit(n: number, low = -100, high = 100, scale = 1) {
    if (n < low || n > high) notes.add('超出滑杆范围的值已限制到边界。')
    return Math.round(Math.max(low, Math.min(high, n)) * scale) / scale
  }
  const tone: Partial<Record<Key, string[]>> = {
    exposure: ['Exposure2012', 'Exposure'],
    contrast: ['Contrast2012', 'Contrast'],
    highlights: ['Highlights2012'],
    shadows: ['Shadows2012'],
    whites: ['Whites2012'],
    blacks: ['Blacks2012'],
    tint: ['Tint', 'IncrementalTint'],
    saturation: ['Saturation'],
    vibrance: ['Vibrance'],

    grain: ['GrainAmount'],
  }
  for (const key of keys) {
    const names = tone[key]
    if (!names) continue
    const n = numeric(...names)
    if (n !== undefined)
      preset.values[key] = key === 'exposure' ? fit(n, -5, 5, 100) : fit(n, positive.includes(key) ? 0 : -100)
  }
  const detailFields: Partial<Record<DevelopKey, string[]>> = {
    luminance: ['LuminanceSmoothing'],
    luminanceDetail: ['LuminanceNoiseReductionDetail'],
    luminanceContrast: ['LuminanceNoiseReductionContrast'],
    colorNoise: ['ColorNoiseReduction'],
    colorDetail: ['ColorNoiseReductionDetail'],
    colorSmoothness: ['ColorNoiseReductionSmoothness'],
    radius: ['SharpenRadius'],
    sharpenDetail: ['SharpenDetail'],
    masking: ['SharpenEdgeMasking'],
    texture: ['Texture'],
    clarity: ['Clarity2012', 'Clarity'],
    dehaze: ['Dehaze'],
  }
  const sharpen = numeric('Sharpness')
  const extraSharp = ['SharpenRadius', 'SharpenDetail', 'SharpenEdgeMasking'].some((name) => fields.has(name))
  if (extraSharp || (sharpen !== undefined && sharpen > 100)) {
    if (sharpen !== undefined) preset.develop = { ...developDefaults, amount: fit(sharpen, 0, 150) }
  } else if (sharpen !== undefined) preset.values.sharpness = fit(sharpen, 0)
  for (const [k, names] of Object.entries(detailFields)) {
    const n = numeric(...names)
    if (n === undefined) continue
    const key = k as DevelopKey
    const { min, max, step } = adjustRange(key)
    preset.develop ??= { ...developDefaults }
    preset.develop[key] = fit(n, min, max, 1 / step)
  }
  if (preset.develop) notes.add('细节、降噪和质感按相应滑杆近似映射，未导入 Adobe 的 AI 处理结果。')
  const finish = readFinishXmp(numeric, fit)
  if (finish) {
    preset.finish = finish
    notes.add('颜色分级、分离色调或原色校准已近似映射至「后调色」。应用时将替换该组参数。')
  }
  const temperature = numeric('Temperature', 'IncrementalTemperature')
  if (temperature !== undefined) {
    fields.delete('WhiteBalance')
    if (temperature >= 2000 && temperature <= 50000) {
      // Rendered sRGB has no sensor white point. A reciprocal-temperature
      // approximation keeps daylight neutral and maps the two end stops.
      const shift = 1 / 5500 - 1 / temperature
      const span = shift < 0 ? 1 / 2000 - 1 / 5500 : 1 / 5500 - 1 / 50000
      preset.values.temp = fit((100 * shift) / span)
      notes.add('色温按 5500 K 为中性点换算，建议按原片微调。')
    } else {
      requireValue(Math.abs(temperature) <= 100, 'XMP 色温超出相对值或开尔文范围')
      preset.values.temp = fit(temperature)
    }
  }
  const amount = numeric('PostCropVignetteAmount')
  if (amount !== undefined) {
    if (amount <= 0) preset.values.vignette = fit(-amount, 0)
    else notes.add('不支持亮角，已跳过正值暗角。')
  }
  const mono = take('ConvertToGrayscale')
  if (mono !== undefined) {
    const v = scalar(mono)
    requireValue(/^(true|false|0|1)$/i.test(v), 'XMP 黑白设置无效')
    if (/^(true|1)$/i.test(v)) {
      preset.values.saturation = -100
      notes.add('黑白效果通过去饱和近似。')
    }
  }
  const slices = [
    ['Hue', 'hue'],
    ['Saturation', 'sat'],
    ['Luminance', 'lum'],
  ] as const
  let hasHsl = false
  const bands = colors.map((color) => {
    const band = { hue: 0, sat: 0, lum: 0 }
    for (const [kind, axis] of slices) {
      const number = numeric(kind + 'Adjustment' + color)
      if (number === undefined) continue
      band[axis] = fit(number)
      hasHsl = true
    }
    return band
  })
  if (hasHsl) {
    preset.mixer = bands
    notes.add('HSL 按八色整组导入，未指定的色段设为 0。')
  }
  for (const [channel, suffix] of xmpCurveChannels) {
    const modern = take('ToneCurvePV2012' + suffix)
    const legacy = take('ToneCurve' + suffix)
    const item = modern ?? legacy
    if (item === undefined) continue
    requireValue(
      typeof item !== 'string' && item.children.length === 1 && is(item.children[0], rdf, 'Seq'),
      'XMP 曲线需要 RDF 序列',
    )
    const points = item.children[0].children.map((li) => {
      const match = /^(\d{1,3})\s*,\s*(\d{1,3})$/.exec(scalar(li))
      requireValue(is(li, rdf, 'li') && match, 'XMP 曲线控制点无效')
      return [Number(match[1]), Number(match[2])]
    })
    preset.curves ??= {}
    preset.curves[channel] = curve(points)
    if (channel === 'rgb') {
      fields.delete('ToneCurveName')
      fields.delete('ToneCurveName2012')
    }
  }
  return { preset: validate(preset), xmp: true, skipped: [...fields.keys()], notes: [...notes] }
}

export function parsePresetFile(filename: string, text: string): ImportedPreset {
  requireValue(
    text.length <= presetFileLimit && new TextEncoder().encode(text).length <= presetFileLimit,
    '预设不能超过 1 MiB',
  )
  const content = text.replace(/^\uFEFF/, '')
  requireValue(content.trim(), '预设文件为空')
  if (/\.xmp$/i.test(filename)) return parseXmp(content, filename)
  if (/\.islook$/i.test(filename)) return parseNative(content)
  throw Error('请选择 .xmp 或 .islook 预设')
}

export async function readPresetFile(file: File) {
  requireValue(file.size <= presetFileLimit, '预设不能超过 1 MiB')
  const bytes = await file.arrayBuffer()
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    throw Error('请使用 UTF-8 编码的预设文件')
  }
  return parsePresetFile(file.name, text)
}

// A batch shares one index so names allocated earlier in the import are taken too.
export function reservePresetName(name: string, lowercaseNames: Set<string>) {
  let result = name
  for (let i = 2; lowercaseNames.has(result.toLowerCase()); i++) {
    const suffix = ' (' + i + ')'
    result = trimName(name, 20 - suffix.length) + suffix
  }
  lowercaseNames.add(result.toLowerCase())
  return result
}

export function uniquePresetName(name: string, presets: Preset[]) {
  return reservePresetName(name, new Set(presets.map((p) => p.name.toLowerCase())))
}
