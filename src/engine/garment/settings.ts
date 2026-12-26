import { paint, type BrushStroke } from '../masks/brush.ts'
import { pack, transformMap, unpack, type Raster } from '../masks/raster.ts'
import { regionWeights } from '../masks/semantic.ts'

export const garmentLabels = {
  wrinkles: '衣物去皱',
  upperFine: '上衣细褶皱',
  upperCoarse: '上衣粗褶皱',
  lowerFine: '下装细褶皱',
  lowerCoarse: '下装粗褶皱',
  dust: '去灰尘',
  lint: '去细毛',
  sweat: '淡化汗渍',
  edge: '衣缘柔顺',
  texture: '织物细节',
  neutral: '去杂色',
  white: '白衣提亮',
  dark: '深衣细节',
  brightness: '衣物明暗',
  saturation: '衣物饱和度',
  dye: '换色强度',
  dyeHue: '目标色相',
}
export const garmentRanges = {
  all: '全部',
  light: '浅色',
  dark: '深色',
  color: '彩色',
}
export type GarmentKey = keyof typeof garmentLabels
export type GarmentRange = keyof typeof garmentRanges
export type GarmentSettings = Partial<Record<GarmentKey, number>> & { range?: GarmentRange }
export type Divider = { from: 'top' | 'right' | 'bottom' | 'left'; position?: number }
// map is the same packed, two-plane class map used for semantic adjustments.
// Keep a separate reference so deleting the last local mask keeps clothing edits.
export type GarmentEdit = GarmentSettings & { map: Raster; custom?: Raster; manual?: true; divider?: Divider }
export const garmentMask = (edit?: GarmentEdit) => (edit?.manual ? undefined : edit?.map)
export const garmentKeys = Object.keys(garmentLabels) as GarmentKey[]
export const garmentMin = (key: GarmentKey) => (key === 'brightness' || key === 'saturation' ? -100 : 0)
export const garmentMax = (key: GarmentKey) => (key === 'dyeHue' ? 359 : 100)
export const defaultDyeHue = 205

export function validGarment(value: unknown): value is GarmentSettings {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const entries = Object.entries(value)
  return (
    entries.length > 0 &&
    entries.every(([key, n]) =>
      key === 'range'
        ? typeof n === 'string' && Object.hasOwn(garmentRanges, n)
        : Object.hasOwn(garmentLabels, key) &&
          Number.isInteger(n) &&
          n >= garmentMin(key as GarmentKey) &&
          n <= garmentMax(key as GarmentKey),
    )
  )
}
export const wrinkleKeys = ['upperFine', 'upperCoarse', 'lowerFine', 'lowerCoarse'] as const
export type WrinkleKey = (typeof wrinkleKeys)[number]
export function wrinkleAmount(edit: GarmentSettings, key: WrinkleKey) {
  return edit[key] ?? edit.wrinkles ?? 0
}
export function hasGarment(settings?: GarmentSettings) {
  return (
    !!settings &&
    (wrinkleKeys.some((k) => !!wrinkleAmount(settings, k)) ||
      garmentKeys.some((k) => k !== 'wrinkles' && k !== 'dyeHue' && !!settings[k]))
  )
}

// Explicit allow-list. A preset or sync must never carry photo-specific pixels.
export function garmentConfig(settings: GarmentSettings): GarmentSettings {
  const out: GarmentSettings = {}
  if (settings.range !== undefined) out.range = settings.range
  for (const k of garmentKeys) if (settings[k] !== undefined) out[k] = settings[k]
  return out
}

export function scaledGarment(settings: GarmentSettings, percent: number): GarmentSettings {
  const scaled = garmentConfig(settings)
  for (const k of garmentKeys) {
    // Template strength changes paint coverage, never the target colour.
    if (k === 'dyeHue') continue
    const value = settings[k]
    if (value !== undefined)
      scaled[k] = Math.max(garmentMin(k), Math.min(100, Math.round((value * percent) / 100))) || 0
  }
  return scaled
}

export function transformGarment(edit: GarmentEdit, rotate: boolean): GarmentEdit {
  const sides = ['top', 'right', 'bottom', 'left'] as const
  const i = sides.indexOf(edit.divider?.from ?? 'top')
  const from = sides[(rotate ? i + 1 : 4 - i) % 4]
  return {
    ...edit,
    map: transformMap(edit.map, rotate),
    divider: { ...edit.divider, from },
    ...(edit.custom ? { custom: transformMap(edit.custom, rotate) } : {}),
  }
}

// The empty map supplies brush geometry only. Do not lend it to semantic
// selection or to other photos; no segmentation has run on this frame.
export function manualGarment(width: number, height: number): GarmentEdit {
  const scale = Math.min(1, 1024 / Math.max(width, height))
  const w = Math.max(1, Math.round(width * scale)),
    h = Math.max(1, Math.round(height * scale))
  return { map: pack(w, h, 2, new Uint8Array(w * h * 2)), manual: true }
}

export function paintGarment(edit: GarmentEdit, stroke: BrushStroke): GarmentEdit {
  const { map, custom } = edit
  if (map.planes !== 2 || (custom && (custom.planes !== 1 || custom.w !== map.w || custom.h !== map.h)))
    throw Error('衣物选区尺寸不符')
  const weights = custom ? unpack(custom).slice() : regionWeights(map, 16)
  return { ...edit, custom: pack(map.w, map.h, 1, paint(weights, map.w, map.h, stroke)) }
}
