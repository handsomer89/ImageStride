import type { DetailRegions } from '../../engine/masks/detail'
import { readLimit, type JpegLimit } from './jpegLimit.ts'

export type OutputSize = 'full' | 'edge' | 'saved' | 'classic' | 'detail'
export type OutputFormat = 'image/jpeg' | 'image/png' | 'image/tiff'
export type Naming =
  | { kind: 'suffix'; text: string }
  | { kind: 'base'; text: string; start: number; digits: number }
export type ExportSettings = {
  format: OutputFormat
  precision?: true
  quality: number
  jpegLimit?: JpegLimit
  size: OutputSize
  edge?: number
  strength?: number
  regions?: DetailRegions
  naming: Naming
}
export type ExportPreset = { name: string; settings: ExportSettings }
export type ExportLibrary = { last?: ExportSettings; presets: ExportPreset[] }
export type PlannedFile = { name: string; numbered: boolean }

export const exportKey = 'imagestride.export.v1'
export const defaultSettings: ExportSettings = {
  format: 'image/jpeg',
  quality: 95,
  size: 'full',
  naming: { kind: 'suffix', text: '_精修' },
}
export const builtins: ExportPreset[] = [
  { name: '原尺寸 · JPEG 95%', settings: defaultSettings },
  {
    name: '快速预览 · 长边 1600 px',
    settings: {
      format: 'image/jpeg',
      quality: 85,
      size: 'edge',
      edge: 1600,
      naming: { kind: 'suffix', text: '_预览' },
    },
  },
  { name: '无损原尺寸 · PNG', settings: { ...defaultSettings, format: 'image/png' } },
]

const integer = (v: unknown, min: number, max: number): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const sizes = new Set<OutputSize>(['full', 'edge', 'saved', 'classic', 'detail'])
const portable = (text: string) => text.normalize('NFC').replace(/[\x00-\x1f<>:"/\\|?*]/g, '_')

// Rebuild only active fields. Never copy a picker result, photo record, or unused
// custom name into the reusable configuration, even from a modified local store.
export function settingsForExport(input: unknown): ExportSettings | undefined {
  if (!object(input)) return
  const { format, quality, size, naming, edge, strength, regions } = input
  if (input.precision !== undefined && (input.precision !== true || (size !== 'full' && size !== 'edge'))) return
  if (format !== 'image/jpeg' && format !== 'image/png' && !(format === 'image/tiff' && input.precision)) return
  if (!integer(quality, 1, 100) || !sizes.has(size as OutputSize)) return
  if (!object(naming) || typeof naming.text !== 'string' || naming.text.length > 48) return
  const text = portable(naming.text)
  let checked: Naming
  if (naming.kind === 'suffix') checked = { kind: 'suffix', text }
  else if (naming.kind === 'base' && integer(naming.start, 1, 999999) && integer(naming.digits, 1, 6))
    checked = { kind: 'base', text, start: naming.start, digits: naming.digits }
  else return
  const out: ExportSettings = { format, quality, size: size as OutputSize, naming: checked }
  if (input.precision) out.precision = true
  if (format === 'image/jpeg' && input.jpegLimit !== undefined) {
    const limit = readLimit(input.jpegLimit)
    if (!limit) return
    out.jpegLimit = limit
  }
  if (size === 'edge') {
    if (!integer(edge, 1, 65535)) return
    out.edge = edge
  } else if (size === 'detail') {
    if (!integer(strength, 0, 100)) return
    out.strength = strength
    if (regions !== undefined) {
      if (!object(regions)) return
      const { face, body, background } = regions
      if (!integer(face, 0, 100) || !integer(body, 0, 100) || !integer(background, 0, 100)) return
      out.regions = { face, body, background }
    }
  }
  return out
}

export function presetName(value: string) {
  const name = value.normalize('NFC').trim()
  if (!name || name.length > 32 || portable(name) !== name) return ''
  if (builtins.some((p) => p.name.toLowerCase() === name.toLowerCase())) return ''
  return name
}

export function readExports(text: string | null): ExportLibrary {
  const presets: ExportPreset[] = []
  if (!text || text.length > 128_000) return { presets }
  try {
    const data: unknown = JSON.parse(text)
    if (!object(data)) return { presets }
    const seen = new Set<string>()
    if (Array.isArray(data.presets)) {
      for (const item of data.presets) {
        if (!object(item) || typeof item.name !== 'string') continue
        const name = presetName(item.name)
        const settings = settingsForExport(item.settings)
        if (!name || !settings || seen.has(name.toLowerCase())) continue
        seen.add(name.toLowerCase())
        presets.push({ name, settings })
      }
    }
    return { last: settingsForExport(data.last), presets }
  } catch {
    return { presets }
  }
}

export function loadExports(): ExportLibrary {
  try {
    return readExports(localStorage.getItem(exportKey))
  } catch {
    return { presets: [] }
  }
}
export function writeExports(library: ExportLibrary) {
  try {
    const text = JSON.stringify(library)
    if (text.length > 128_000) return false
    localStorage.setItem(exportKey, text)
    return true
  } catch {
    return false
  }
}

export function unavailable(
  settings: ExportSettings,
  options: { configured: boolean; capable: boolean; ready: boolean; zoneReady: boolean },
) {
  const { size } = settings
  if (size === 'saved' && !options.configured) return '当前照片没有可用的逐张超清设置'
  if ((size === 'classic' || size === 'detail') && !options.capable) return '所选照片不支持放大两倍'
  if (size === 'detail' && !options.ready) return '请先在模型中心启用 AI 超清'
  if (size === 'detail' && settings.regions && !options.zoneReady) return '请先安装智能选区模型'
  return ''
}

const device = /^(con|conin\$|conout\$|aux|nul|prn|clock\$|com[\d¹²³]|lpt[\d¹²³])$/i
export function planFiles(
  items: readonly { name: string }[],
  naming: Naming,
  format: OutputFormat,
): PlannedFile[] {
  const used = new Set<string>()
  const next = new Map<string, number>()
  const ext = format === 'image/tiff' ? '.tiff' : format === 'image/png' ? '.png' : '.jpg'
  const text = portable(naming.text)
  const suffix = naming.kind === 'suffix' ? text : ''
  const room = Math.max(1, 80 - Array.from(suffix).length)
  return items.map((item, i) => {
    let stem: string
    if (naming.kind === 'base') {
      const number = items.length > 1 ? '_' + String(naming.start + i).padStart(naming.digits, '0') : ''
      stem = (text.trim() || 'ImageStride') + number
    } else {
      const source = portable(item.name.replace(/\.[^.]+$/, ''))
      stem = Array.from(source).slice(0, room).join('') + suffix
    }
    stem =
      stem
        .normalize('NFC')
        .trim()
        .replace(/[. ]+$/, '') || 'ImageStride'
    if (device.test(stem.split('.')[0].trim()) || stem.startsWith('.')) stem = '_' + stem
    const key = stem.toLowerCase()
    let n = next.get(key) ?? 1
    let name = stem
    while (used.has(name.toLowerCase())) name = stem + '_' + ++n
    next.set(key, n)
    used.add(name.toLowerCase())
    return { name: name + ext, numbered: n > 1 }
  })
}
