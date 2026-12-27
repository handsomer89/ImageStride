import {
  detailKeys,
  developDefaults,
  developKeys,
  noiseKeys,
  presenceKeys,
  type CameraInfo,
  type DevelopSettings,
} from './settings.ts'

export const rawStarts = ['原始', '标准', '高感人像'] as const
type Start = (typeof rawStarts)[number]

// A legacy neural setting without a model was rendered with NAFNet. Keep
// that identity when opening the detail dialog or nudging another slider.
export function settingsForEditing(saved: DevelopSettings | undefined, preferred?: string): DevelopSettings {
  return {
    ...developDefaults,
    ...saved,
    model: saved?.model ?? (!saved?.neural && preferred === 'drunet' ? 'drunet' : 'denoise'),
  }
}

export function manualSettings(v: DevelopSettings) {
  if (
    !v.profile &&
    !v.recover &&
    !v.blotches &&
    !v.brightDetail &&
    developKeys.every((k) => v[k] === developDefaults[k])
  )
    return
  if (v.neural) return v
  const { model: unused, ...classic } = v
  return classic
}

// One explicit user action replaces only noise and sharpening. Texture,
// clarity and dehaze belong to the independent effects section.
export function rawStart(start: Start, current: DevelopSettings, camera?: CameraInfo): DevelopSettings {
  const base: DevelopSettings = { ...developDefaults }
  if (current.profile) base.profile = current.profile
  if (current.recover) base.recover = true
  for (const key of presenceKeys) base[key] = current[key]
  if (start === '原始') return base
  if (start === '标准') return { ...base, amount: 40, colorNoise: 25 }
  const iso = camera?.iso
  const known = iso !== undefined && Number.isFinite(iso) && iso > 0
  const stops = Math.min(7, Math.max(0, Math.log2((known ? iso : 800) / 100)))
  return {
    ...base,
    fbdd: camera?.bayer === true && known && iso >= 1600 ? 1 : 0,
    luminance: Math.round(6 + 5.2 * stops),
    luminanceDetail: 60,
    luminanceContrast: 12,
    colorNoise: Math.round(24 + 4.5 * stops),
    blotches: Math.round(11 + 8 * stops),
    colorDetail: 48,
    colorSmoothness: 60,
    amount: Math.round(37 - 2 * stops),
    sharpenDetail: 22,
    masking: Math.round(30 + 6 * stops),
  }
}

export function sameDetails(current: DevelopSettings, target: DevelopSettings) {
  return (
    (current.blotches ?? 0) === (target.blotches ?? 0) &&
    (current.brightDetail ?? 0) === (target.brightDetail ?? 0) &&
    detailKeys.every((key) => current[key] === target[key]) &&
    noiseKeys.every((key) => current[key] === target[key])
  )
}

export function automaticAI(
  current: DevelopSettings,
  model: 'drunet' | 'denoise',
  camera?: CameraInfo,
): DevelopSettings {
  const next = { ...current, model, luminance: 0, colorNoise: 0, neural: 60 }
  delete next.blotches
  // At high gain, fine grain and broad chroma clouds have different scales.
  // FBDD has already treated sensor noise when it is explicitly enabled.
  const iso = camera?.iso
  if (!current.fbdd && iso && Number.isFinite(iso) && iso >= 1600) {
    const stops = Math.min(4, Math.log2(iso / 1600))
    next.neural = Math.round((model === 'drunet' ? 69 : 63) + stops * 3)
    next.colorNoise = Math.round(48 + stops * 5)
    next.blotches = Math.round(53 + stops * 6)
  }
  return next
}
