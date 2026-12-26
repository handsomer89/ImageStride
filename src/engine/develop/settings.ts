export type CameraInfo = {
  make?: string
  model?: string
  iso?: number
  focalLength?: number
  aperture?: number
  shutter?: number
  bayer?: boolean
}
export const developDefaults = {
  fbdd: 0,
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
export type DevelopSettings = typeof developDefaults & { model?: NoiseModel }
export type DevelopKey = keyof typeof developDefaults
export const developKeys = Object.keys(developDefaults) as DevelopKey[]
export const detailKeys: DevelopKey[] = ['amount', 'radius', 'sharpenDetail', 'masking']
export const noiseKeys: DevelopKey[] = [
  'fbdd',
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
        max: k === 'amount' ? 150 : k === 'fbdd' ? 2 : 100,
        step: 1,
      }
export function validDevelop(input: unknown): input is DevelopSettings {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return false
  if (Object.keys(input).length !== developKeys.length + Number(Object.hasOwn(input, 'model'))) return false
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
export const hasMicro = (a: DevelopSettings) => !!(a.amount || a.texture || a.clarity || a.dehaze)
export function hasDevelop(a?: DevelopSettings) {
  return !!(a && (a.fbdd || a.neural || hasNoise(a) || hasMicro(a)))
}
export function scaledDevelop(settings: DevelopSettings, percent: number) {
  const copy = { ...settings }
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
  }
}
export const developPad = 16
