import {
  detailKeys,
  developDefaults,
  developKeys,
  noiseKeys,
  presenceKeys,
  type CameraInfo,
  type DevelopSettings,
} from './settings.ts'

// Keep the original NAFNet model on edits that predate model selection.
export function settingsForEditing(saved: DevelopSettings | undefined, preferred?: string): DevelopSettings {
  return {
    ...developDefaults,
    ...saved,
    model: saved?.model ?? (!saved?.neural && preferred === 'drunet' ? 'drunet' : 'denoise'),
  }
}

export function manualSettings(v: DevelopSettings) {
  if (!v.blotches && !v.brightDetail && developKeys.every((k) => v[k] === developDefaults[k])) return
  if (v.neural) return v
  const { model: unused, ...classic } = v
  return classic
}

// Texture, clarity and dehaze are in the separate Effects section.
export function resetDetails(current: DevelopSettings) {
  const next = { ...developDefaults }
  for (const key of presenceKeys) next[key] = current[key]
  return manualSettings(next)
}

export function detailsAdjusted(v: DevelopSettings) {
  return !!(v.blotches || v.brightDetail ||
    detailKeys.some(k => v[k] !== developDefaults[k]) ||
    noiseKeys.some(k => v[k] !== developDefaults[k]))
}

export function automaticAI(
  current: DevelopSettings,
  model: 'drunet' | 'denoise',
  camera?: CameraInfo,
): DevelopSettings {
  const next = { ...current, model, luminance: 0, colorNoise: 0, neural: 60 }
  delete next.blotches
  // At high gain, fine grain and broad chroma clouds have different scales.
  const iso = camera?.iso
  if (iso && Number.isFinite(iso) && iso >= 1600) {
    const stops = Math.min(4, Math.log2(iso / 1600))
    next.neural = Math.round((model === 'drunet' ? 69 : 63) + stops * 3)
    next.colorNoise = Math.round(48 + stops * 5)
    next.blotches = Math.round(53 + stops * 6)
  }
  return next
}
