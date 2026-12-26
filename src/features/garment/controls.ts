import {
  garmentKeys,
  wrinkleAmount,
  type GarmentEdit,
  type GarmentSettings,
  type WrinkleKey,
} from '../../engine/garment/settings.ts'

export const garmentQuick: [string, GarmentSettings][] = [
  ['自然去皱', { wrinkles: 53, texture: 13 }],
  ['白纱提亮', { range: 'light', white: 50, neutral: 42, wrinkles: 32, texture: 15 }],
  ['深衣提质', { range: 'dark', dark: 47, texture: 22, dust: 29, lint: 27 }],
  ['去尘去毛', { dust: 71, lint: 67 }],
]

export function matchesGarment(edit: GarmentEdit, settings: GarmentSettings) {
  return (
    (edit.range ?? 'all') === (settings.range ?? 'all') &&
    garmentKeys.every((k) => (edit[k] ?? 0) === (settings[k] ?? 0))
  )
}

// A quick recipe replaces the settings, keeping the photo's own brush and
// orientation. A removed setting must never continue to affect the result.
export function withGarmentSettings(edit: GarmentEdit, settings: GarmentSettings): GarmentEdit {
  const { map, custom, manual, divider } = edit
  return {
    ...settings,
    map,
    ...(custom && { custom }),
    ...(manual && { manual }),
    ...(divider && { divider }),
  }
}

export const parts = ['整体', '上衣', '下装'] as const
export type Part = (typeof parts)[number]
export type Band = 'fine' | 'coarse' | 'both'

function controls(part: Part, band: Band): WrinkleKey[] {
  const keys: WrinkleKey[] = []
  if (part !== '下装') {
    if (band !== 'coarse') keys.push('upperFine')
    if (band !== 'fine') keys.push('upperCoarse')
  }
  if (part !== '上衣') {
    if (band !== 'coarse') keys.push('lowerFine')
    if (band !== 'fine') keys.push('lowerCoarse')
  }
  return keys
}

export function foldStrength(edit: GarmentEdit, part: Part, band: Band) {
  const keys = controls(part, band)
  return Math.round(keys.reduce((sum, k) => sum + wrinkleAmount(edit, k), 0) / keys.length)
}
export function adjustFold(edit: GarmentEdit, part: Part, band: Band, value: number) {
  const next = { ...edit }
  for (const k of controls(part, band)) next[k] = value
  const strength = next.upperFine ?? edit.wrinkles ?? 0
  if (controls('整体', 'both').every((k) => wrinkleAmount(next, k) === strength)) {
    for (const k of controls('整体', 'both')) delete next[k]
    next.wrinkles = strength
  }
  return next
}
