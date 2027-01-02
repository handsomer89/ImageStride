export type CameraInfo = {
  make?: string
  model?: string
  iso?: number
  focalLength?: number
  aperture?: number
  shutter?: number
}
export const developDefaults = {
  neural: 0,
  luminance: 0,
  luminanceDetail: 50,
  luminanceContrast: 0,
  colorNoise: 0,
  colorDetail: 50,
  colorSmoothness: 50,
  amount: 0,
  radius: 1,
  sharpenDetail: 25,
  masking: 0,
  texture: 0,
  clarity: 0,
  dehaze: 0,
}
export type NoiseModel = 'denoise' | 'drunet'
export type DevelopSettings = typeof developDefaults & {
  model?: NoiseModel
  blotches?: number
  brightDetail?: number
}
// Project snapshots and exchanged presets share one migration boundary.
export function stripRawSettings(item?: { develop?: unknown }) {
  if (!item) return
  const d = item.develop
  if (!d || typeof d !== 'object' || Array.isArray(d)) return
  if ('fbdd' in d || 'profile' in d || 'recover' in d) {
    const { fbdd, profile, recover, ...settings } = d as Record<string, unknown>
    if (Object.keys(settings).length) item.develop = settings
    else delete item.develop
  }
}

// Within one decoded source the network runs before grading and sharpening.
export function denoiseKey({ develop: d }: { develop?: DevelopSettings }, hardware: boolean, adapter = 'auto') {
  return d?.neural ? JSON.stringify([d.model ?? 'denoise', d.neural, hardware, hardware ? adapter : 'cpu']) : ''
}
export type DevelopKey = keyof typeof developDefaults
export const developKeys = Object.keys(developDefaults) as DevelopKey[]
export const detailKeys: DevelopKey[] = ['amount', 'radius', 'sharpenDetail', 'masking']
export const noiseKeys: DevelopKey[] = [
  'neural',
  'luminance',
  'luminanceDetail',
  'luminanceContrast',
  'colorNoise',
  'colorDetail',
  'colorSmoothness',
]
export const presenceKeys: DevelopKey[] = ['texture', 'clarity', 'dehaze']
export const adjustRange = (k: DevelopKey) =>
  k === 'radius'
    ? { min: 0.5, max: 3, step: 0.1 }
    : {
        min: presenceKeys.includes(k) ? -100 : 0,
        max: k === 'amount' ? 150 : 100,
        step: 1,
      }
export function validDevelop(input: unknown): input is DevelopSettings {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return false
  if (
    Object.keys(input).length !==
    developKeys.length +
      ['model', 'blotches', 'brightDetail'].filter((k) => Object.hasOwn(input, k)).length
  )
    return false
  for (const key of ['blotches', 'brightDetail'] as const) {
    if (!(key in input)) continue
    const value = (input as DevelopSettings)[key]
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 100) return false
  }
  if ('model' in input && input.model !== 'denoise' && input.model !== 'drunet') return false
  return developKeys.every((k) => {
    const value = (input as DevelopSettings)[k],
      { min, max, step } = adjustRange(k)
    return (
      Object.hasOwn(input, k) &&
      Number.isFinite(value) &&
      value >= min &&
      value <= max &&
      Number.isInteger(value * (step === 1 ? 1 : 10))
    )
  })
}
export const hasNoise = (a: DevelopSettings) => !!(a.luminance || a.colorNoise)
export const hasMicro = (a: DevelopSettings) =>
  !!(a.amount || a.brightDetail || a.texture || a.clarity || a.dehaze)
export const hasDetails = (a: DevelopSettings) => !!(hasNoise(a) || a.blotches || hasMicro(a))

export function hasDevelop(a?: DevelopSettings) {
  return !!(a && (a.neural || hasDetails(a)))
}

export function scaledDevelop(settings: DevelopSettings, percent: number) {
  const copy = { ...settings }
  if (settings.blotches) copy.blotches = Math.round((settings.blotches * percent) / 100)
  if (settings.brightDetail) copy.brightDetail = Math.round((settings.brightDetail * percent) / 100)
  for (const k of ['neural', 'luminance', 'colorNoise', 'amount', 'texture', 'clarity', 'dehaze'] as const)
    copy[k] = Math.round((settings[k] * percent) / 100)
  return copy
}

export const cameraLabel = (camera?: CameraInfo) => {
  const shutter = camera?.shutter
  return [
    camera?.iso ? 'ISO ' + Math.round(camera.iso) : '',
    camera?.focalLength ? Number(camera.focalLength.toFixed(1)) + ' mm' : '',
    camera?.aperture ? 'ƒ/' + Number(camera.aperture.toFixed(1)) : '',
    shutter
      ? shutter >= 0.25
        ? Number(shutter.toFixed(3)) + ' s'
        : '1/' + Math.round(1 / shutter) + ' s'
      : '',
  ]
    .filter(Boolean)
    .join('　')
}

// Shared CPU/GLSL coefficients. Distances are in 8-bit intensity units.
export function noiseParams(v: DevelopSettings) {
  const l = v.luminance / 100,
    c = v.colorNoise / 100
  const smooth = v.colorSmoothness / 100
  return {
    luma: l * (1.75 - 0.75 * l),
    chroma: c * (2 - c),
    invY: 1 / (5 + (13 + 49 * l) * (1.4 - v.luminanceDetail * 0.01)) ** 2,
    invC: 1 / (7 + (15 + 60 * c) * (1.38 - v.colorDetail * 0.01)) ** 2,
    contrast: v.luminanceContrast / 100,
    step: 2 + Math.floor(smooth * 3),
    smooth: 0.1 + smooth * 1.35,
  }
}

export function sharpParams(v: DevelopSettings) {
  const r = v.radius
  return {
    gain: v.amount / 95,
    detail: v.sharpenDetail / 100,
    mask: v.masking / 100,
    radius2: Math.max(0, Math.min(1, r - 1)),
    radius3: Math.max(0, r - 2),
    radiusScale: Math.min(1, r),
    texture: v.texture * 0.009,
    clarity: v.clarity * 0.006,
    dehaze: v.dehaze * 0.003,
    brightDetail: (v.brightDetail ?? 0) * 0.022,
  }
}
export const developPad = 16
