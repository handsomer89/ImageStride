import { transformMap, type Raster } from '../masks/raster.ts'

export const lightKinds = ['natural', 'fill', 'flash', 'soften', 'spot', 'window', 'beam', 'rim'] as const
export type LightKind = (typeof lightKinds)[number]
export const targets = ['full', 'subject', 'background', 'faces'] as const
export type LightTarget = (typeof targets)[number]
export const maxLights = 4

export type Light = {
  kind: LightKind
  enabled: boolean
  target: LightTarget
  // Positions refer to the complete oriented image, before crop and warp.
  x: number
  y: number
  // Clockwise in image space. Zero faces right, 90 down, 180 left.
  angle: number
  elevation: number
  intensity: number
  radius: number
  softness: number
  shadows: number
  // Front lights retain the original exposure at this slider position.
  shadowBase?: number
  temperature: number
  color: string
}

export type LightingSettings = {
  enabled: boolean
  strength: number
  relief: number
  highlights: number
  useDepth: boolean
  lights: Light[]
}

export type LightingEdit = LightingSettings & { depth?: Raster; matte?: Raster }

export const lightDefaults: Light = {
  kind: 'natural',
  enabled: true,
  target: 'full',
  x: 0.5,
  y: 0.42,
  angle: -142,
  elevation: 38,
  intensity: 75,
  radius: 94,
  softness: 78,
  shadows: 42,
  temperature: 18,
  color: '#ffffff',
}

export const lightingDefaults: LightingSettings = {
  enabled: true,
  strength: 70,
  relief: 62,
  highlights: 100,
  useDepth: false,
  lights: [lightDefaults],
}

const recipes: Record<LightKind, Partial<Light>> = {
  natural: {},
  fill: { angle: -112, elevation: 76, radius: 81, softness: 90, shadows: 14, temperature: 0 },
  flash: { angle: -90, elevation: 82, radius: 68, softness: 39, shadows: 55, temperature: -7 },
  soften: { intensity: 90, radius: 95, softness: 82, temperature: 0, shadows: 0 },
  spot: { angle: -128, elevation: 47, radius: 42, softness: 72, intensity: 86, temperature: 9 },
  window: { angle: -20, elevation: 36, radius: 56, softness: 37, intensity: 88, temperature: 32 },
  beam: { angle: -32, elevation: 42, radius: 28, softness: 50, intensity: 86, temperature: 16 },
  rim: { angle: -43, elevation: 14, radius: 90, softness: 62, intensity: 90, temperature: 35, shadows: 0 },
}

function frontLight(kind: unknown) {
  return kind === 'fill' || kind === 'flash'
}

// Anchor a new lamp at its preset. Older lamps keep their saved appearance
// until the user adjusts shadows, then keep that same anchor across edits.
export function withShadowBase(light: Light): Light {
  return frontLight(light.kind) && light.shadowBase === undefined ? { ...light, shadowBase: light.shadows } : light
}

export function lightPreset(kind: LightKind, patch: Partial<Light> = {}): Light {
  return { ...withShadowBase({ ...lightDefaults, kind, ...recipes[kind] }), ...patch }
}

export function lightingPreset(kind: LightKind, useDepth = false): LightingSettings {
  return {
    ...lightingDefaults,
    strength: kind === 'soften' ? 100 : 70,
    useDepth,
    lights: [lightPreset(kind)],
  }
}

// Groups are parameter presets, never patches copied from a reference image.
export const studioPresets = [
  {
    name: '侧光塑形',
    hint: '左上方主光，右侧减光，轻微提亮轮廓',
    lights: [
      lightPreset('spot', {
        x: 0.4,
        y: 0.38,
        radius: 56,
        angle: -144,
        elevation: 31,
        intensity: 93,
        temperature: 7,
      }),
      lightPreset('natural', {
        x: 0.88,
        y: 0.52,
        angle: -12,
        elevation: 32,
        radius: 56,
        intensity: -54,
        temperature: 0,
      }),
      lightPreset('rim', { angle: -38, intensity: 32, temperature: 0 }),
    ],
  },
  {
    name: '柔光人像',
    hint: '上方柔光与下方反光板，减少眼下阴影',
    lights: [
      lightPreset('fill', { y: 0.22, angle: -90, elevation: 56, radius: 71, intensity: 66, temperature: 8 }),
      lightPreset('soften', { y: 0.52, radius: 57, softness: 68, intensity: 78 }),
      lightPreset('natural', {
        y: 0.83,
        angle: 90,
        elevation: 23,
        radius: 61,
        intensity: 25,
        temperature: -8,
      }),
    ],
  },
  {
    name: '暖阳逆光',
    hint: '右上方有色轮廓光与左侧轻柔补光',
    lights: [
      lightPreset('natural', {
        x: 0.88,
        y: 0.03,
        angle: -38,
        elevation: 16,
        radius: 101,
        intensity: 73,
        temperature: 58,
      }),
      lightPreset('rim', {
        x: 0.68,
        y: 0.27,
        angle: -34,
        elevation: 11,
        radius: 87,
        intensity: 98,
        temperature: 66,
      }),
      lightPreset('fill', { angle: -165, elevation: 45, intensity: 40, temperature: -5 }),
    ],
  },
  {
    name: '冷暖双灯',
    hint: '青色侧光与暖色面光，降低环境亮度',
    lights: [
      lightPreset('natural', {
        x: 0.5,
        y: 0.5,
        elevation: 90,
        radius: 135,
        shadows: 0,
        intensity: -50,
        temperature: 0,
      }),
      lightPreset('spot', {
        x: 0.2,
        y: 0.36,
        angle: -157,
        elevation: 32,
        radius: 61,
        intensity: 97,
        temperature: 20,
        color: '#ff9952',
      }),
      lightPreset('spot', {
        x: 0.82,
        y: 0.53,
        angle: 8,
        elevation: 24,
        radius: 63,
        intensity: 98,
        temperature: -21,
        color: '#49c7ff',
      }),
    ],
  },
] as const

export function studioPreset(index: number, useDepth = false): LightingSettings {
  const choice = studioPresets[index] ?? studioPresets[0]
  return { ...lightingDefaults, useDepth, lights: choice.lights.map((light) => ({ ...light })) }
}

export function lightingNeeds(settings: LightingSettings) {
  return {
    depth: settings.useDepth,
    matte: settings.lights.some((l) => l.target === 'subject' || l.target === 'background'),
    faces: settings.lights.some((l) => l.target === 'faces'),
  }
}

export function hasLighting(settings?: LightingSettings) {
  return !!(
    settings?.enabled &&
    settings.strength > 0 &&
    settings.lights.some((l) => l.enabled && l.intensity !== 0)
  )
}

export function lightingConfig(edit: LightingEdit): LightingSettings {
  const { enabled, strength, relief, highlights, useDepth, lights } = edit
  return { enabled, strength, relief, highlights, useDepth, lights: lights.map((light) => ({ ...light })) }
}

export function scaledLighting(settings: LightingSettings, percent: number): LightingSettings {
  return {
    ...lightingConfig(settings),
    strength: Math.round((settings.strength * Math.max(0, Math.min(100, percent))) / 100),
  }
}

const point = (v: number) => Math.round(Math.max(0, Math.min(1, v)) * 1e6) / 1e6
export function placeLight<T extends LightingSettings>(edit: T, index: number, x: number, y: number): T {
  if (!Number.isInteger(index) || !edit.lights[index] || !Number.isFinite(x) || !Number.isFinite(y))
    return edit
  const lights = edit.lights.map((l, i) => (i === index ? { ...l, x: point(x), y: point(y) } : l))
  return { ...edit, lights }
}

export function transformLighting(edit: LightingEdit, rotate: boolean): LightingEdit {
  const lights = edit.lights.map((l) => {
    const angle = rotate ? l.angle + 90 : 180 - l.angle
    return {
      ...l,
      x: point(1 - (rotate ? l.y : l.x)),
      y: rotate ? l.x : l.y,
      angle: ((angle + 540) % 360) - 180,
    }
  })
  return {
    ...edit,
    lights,
    ...(edit.depth ? { depth: transformMap(edit.depth, rotate) } : {}),
    ...(edit.matte ? { matte: transformMap(edit.matte, rotate) } : {}),
  }
}

function fields(value: unknown, schema: object): value is Record<string, unknown> {
  return (
    !!value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.keys(value).length === Object.keys(schema).length &&
    Object.keys(schema).every((k) => Object.hasOwn(value, k))
  )
}
function range(v: unknown, min = 0, max = 100) {
  return typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max
}
function position(v: unknown) {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1
}

const frontFields = { ...lightDefaults, shadowBase: 0 }

export function validLighting(value: unknown): value is LightingSettings {
  if (
    !fields(value, lightingDefaults) ||
    typeof value.enabled !== 'boolean' ||
    typeof value.useDepth !== 'boolean' ||
    !range(value.strength) ||
    !range(value.relief) ||
    !range(value.highlights)
  )
    return false
  const lamps = value.lights
  return (
    Array.isArray(lamps) &&
    lamps.length >= 1 &&
    lamps.length <= maxLights &&
    Array.from(lamps).every(
      (l) =>
        (fields(l, lightDefaults) || (fields(l, frontFields) && frontLight(l.kind) && range(l.shadowBase))) &&
        typeof l.enabled === 'boolean' &&
        lightKinds.includes(l.kind as LightKind) &&
        targets.includes(l.target as LightTarget) &&
        position(l.x) &&
        position(l.y) &&
        range(l.angle, -180, 180) &&
        range(l.elevation, 0, 90) &&
        range(l.intensity, -100) &&
        range(l.radius, 5, 150) &&
        range(l.softness) &&
        range(l.shadows) &&
        range(l.temperature, -100) &&
        typeof l.color === 'string' &&
        /^#[0-9a-f]{6}$/i.test(l.color),
    )
  )
}
