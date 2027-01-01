import { defaults, type Adjustments } from '../engine/imaging.ts'
import type { PresetPreview } from './presets/preview.ts'
export type Crop = { x: number; y: number; w: number; h: number }
import type { Face } from '../engine/faces'
import type { Warp } from '../engine/liquify'
import type { Mixer } from '../engine/mixer'
import { reuseLayerImage, type Layer } from '../engine/layers.ts'
import { transferable, transformImageLayer, transformRectangle } from '../engine/layerGeometry.ts'
import type { Curves } from '../engine/curves'
import { scaledCurves } from '../engine/curves.ts'
import {
  hasLighting,
  scaledLighting,
  transformLighting,
  type LightingEdit,
  type LightingSettings,
} from '../engine/lighting/settings.ts'
import { transformGuard, type GuardEdit, type GuardSettings } from '../engine/guard/mask.ts'
import { transformLens, type LensEdit, type LensSettings } from '../engine/depth/lens.ts'
import { hasFinish, scaledFinish, type FinishSettings } from '../engine/finishing/settings.ts'
import {
  garmentKeys,
  hasGarment,
  scaledGarment,
  transformGarment,
  type GarmentEdit,
  type GarmentSettings,
} from '../engine/garment/settings.ts'
import { transformHealing, type HealingStroke } from '../engine/healing/stroke.ts'
import {
  hasDevelop,
  scaledDevelop,
  type DevelopSettings,
  type CameraInfo,
} from '../engine/develop/settings.ts'
import { scaledDetail, type DetailSettings } from '../engine/masks/detail.ts'
import {
  transformSemantic,
  hasRegion,
  scaleRegions,
  type SemanticEdit,
  type RegionSettings,
} from '../engine/masks/semantic.ts'
import { transformBackdrop, type PhotoBackdrop, type BackdropConfig } from '../engine/masks/background.ts'
import { scaledLut, type LutEdit } from '../engine/lut.ts'
import {
  transformComplexion,
  type ComplexionEdit,
  type ComplexionSettings,
} from '../engine/portrait/complexion.ts'
import { transformRepair, type RepairEdit, type RepairSettings } from '../engine/portrait/repair.ts'
import {
  legacyLinked,
  pairs,
  type PortraitEdit,
  type PortraitPatch,
  type PortraitKey,
} from '../engine/portrait/types.ts'
import { transformPortrait, selectPortrait, hasPortrait } from '../engine/portrait/settings.ts'
import type { LocalAdjust } from '../engine/localAdjust'

export const labels = {
  temp: '色温',
  tint: '色调',
  exposure: '曝光',
  contrast: '对比度',
  highlights: '高光',
  shadows: '阴影',
  whites: '白色色阶',
  blacks: '黑色色阶',
  vibrance: '自然饱和度',
  saturation: '饱和度',
  sharpness: '锐化',
  vignette: '暗角',
  grain: '颗粒',
  smooth: '质感磨皮',
  even: '均匀肤色',
  brighten: '肤色提亮',
}
export type Key = keyof Adjustments
export const keys = Object.keys(labels) as Key[]
export const groups: { title: string; keys: Key[] }[] = [
  { title: '白平衡', keys: ['temp', 'tint'] },
  { title: '光影', keys: ['exposure', 'contrast', 'highlights', 'shadows', 'whites', 'blacks'] },
  { title: '色彩', keys: ['vibrance', 'saturation'] },
  { title: '质感', keys: ['sharpness', 'vignette', 'grain'] },
  { title: '人像美化', keys: ['smooth', 'even', 'brighten'] },
]
// Missing source preserves legacy interpolation. Null records an unsuccessful search.
export type Spot = {
  x: number
  y: number
  r: number
  source?: { x: number; y: number } | null
  tight?: boolean
}
type Skin = Pick<Adjustments, 'smooth' | 'even' | 'brighten'>
const effectGroups = [
  'crop',
  'lut',
  'complexion',
  'garment',
  'semantic',
  'background',
  'local',
  'layers',
  'detail',
  'guard',
  'lighting',
  'lens',
  'develop',
  'finish',
] as const
export type EffectGroup = (typeof effectGroups)[number]
export type Edit = {
  syncedEffects?: EffectGroup[]
  values: Adjustments
  // Older projects have no flag. Only newly created edits opt into the soft response.
  softExposure?: boolean
  manual: Key[]
  rotation: number
  mirror: boolean
  spots: Spot[]
  healing?: HealingStroke[]
  crop: Crop | null
  face: Face | null
  individuals: (Face & Skin)[]
  warps: Warp[]
  mixer?: Mixer
  manualMixer?: boolean
  layers?: Layer[]
  curves?: Curves
  manualCurves?: boolean
  local?: LocalAdjust
  portrait?: PortraitEdit
  repair?: RepairEdit
  complexion?: ComplexionEdit
  garment?: GarmentEdit
  semantic?: SemanticEdit
  background?: PhotoBackdrop
  lut?: LutEdit
  detail?: DetailSettings
  develop?: DevelopSettings
  finish?: FinishSettings
  lighting?: LightingEdit
  lens?: LensEdit
  guard?: GuardEdit
  /** An explicit per-photo opt-out before the first mask exists. */
  guardPaused?: true
}
export function blank(): Edit {
  return {
    values: { ...defaults },
    softExposure: true,
    manual: [],
    rotation: 0,
    mirror: false,
    spots: [],
    crop: null,
    face: null,
    individuals: [],
    warps: [],
  }
}
export type Photo = {
  id: string
  name: string
  width: number
  height: number
  favorite?: boolean
  label?: string
  edit: Edit
  exported: boolean
  // JPEG/PNG data URLs for imports and the browser. Desktop reopen uses
  // local session URLs backed by the same saved thumbnail bytes.
  thumb: string
  sample?: number
  raw?: boolean
  /** Import provenance. Absent on older photos, which keep their original rendering. */
  precisionSource?: 'raw' | 'srgb' | 'png16'
  camera?: CameraInfo
  copyOf?: string
  /** Original basename for virtual copies, independent of the editable catalog name. */
  sourceName?: string
  transparent?: boolean
}
export type Preset = {
  name: string
  values: Partial<Adjustments>
  preview?: PresetPreview
  keywords?: string[]
  // Local source attribution only. Never an adjustment or part of a file.
  hubCode?: string
  // Oriented display width / height, independent of position and source pixels.
  cropRatio?: number
  softExposure?: boolean
  mixer?: Mixer
  curves?: Curves
  portrait?: PortraitPatch
  independentSides?: true
  repair?: RepairSettings
  complexion?: ComplexionSettings
  garment?: GarmentSettings
  semantic?: RegionSettings[]
  background?: BackdropConfig
  lut?: LutEdit
  detail?: DetailSettings
  develop?: DevelopSettings
  finish?: FinishSettings
  lighting?: LightingSettings
  lens?: LensSettings
  guard?: GuardSettings
}
export type Project = {
  summary?: { count: number; edited: number; exported: number; cover?: string; missing?: boolean; legacy?: boolean }
  id: string; name: string; photos: Photo[]; current: string; trashed?: boolean }
export type Library = {
  projectFiles?: {
    directory: string; legacy?: boolean; archive?: boolean; standby?: boolean; last?: string
    presetStatus?: 'partial' | 'unavailable'; temporary?: boolean; migrationCopies?: boolean
  }
  projects: Project[]; active: string; presets: Preset[]; presetEdition?: 2 }
export const looks: Preset[] = [
  {
    name: '落日余温',
    values: { temp: 36, tint: 7, contrast: 12, exposure: 0.1, shadows: 14, highlights: -16, grain: 14 },
  },
  {
    name: '奶油柔光',
    values: {
      exposure: 0.32,
      blacks: 20,
      contrast: -26,
      highlights: -25,
      temp: 12,
      saturation: -15,
      smooth: 34,
      brighten: 18,
    },
  },
  {
    name: '经典黑白',
    values: { saturation: -100, contrast: 22, exposure: 0.12, highlights: -12, grain: 15, sharpness: 22 },
  },
  { name: '人像精修', values: { smooth: 65, even: 50, brighten: 32, sharpness: 15 } },
]
export const modified = (edit: Edit) =>
  !!(
    edit.crop ||
    edit.rotation ||
    edit.mirror ||
    edit.spots.length ||
    edit.healing?.length ||
    edit.warps.length ||
    edit.individuals.length ||
    (edit.portrait && hasPortrait(edit.portrait)) ||
    (edit.lut?.enabled && edit.lut.strength > 0) ||
    edit.semantic?.layers.some(hasRegion) ||
    hasGarment(edit.garment) ||
    edit.complexion?.strength ||
    Object.values(edit.complexion?.people ?? {}).some((v) => v.strength) ||
    edit.background ||
    hasDevelop(edit.develop) ||
    hasFinish(edit.finish) ||
    hasLighting(edit.lighting) ||
    (edit.lens?.enabled && edit.lens.strength) ||
    (edit.guard?.enabled && edit.guard.strength) ||
    edit.detail ||
    edit.mixer ||
    edit.curves ||
    edit.local ||
    edit.layers?.length ||
    keys.some((k) => edit.values[k] !== 0)
  )
export function sameFace(f: Face, g: Face) {
  return Math.hypot(f.x - g.x, f.y - g.y) < Math.min(f.size, g.size) * 0.27
}
export function activeValues(e: Edit) {
  const entry = e.face && e.individuals.find((f) => sameFace(f, e.face!))
  return entry ? { ...e.values, smooth: entry.smooth, even: entry.even, brighten: entry.brighten } : e.values
}
export function adjust(e: Edit, v: Partial<Adjustments>) {
  const face = e.face
  if (!face || !Object.keys(v).some((k) => groups[4].keys.includes(k as Key))) return patchValues(e, v)
  const { smooth, even, brighten } = { ...activeValues(e), ...v }
  const rest = e.individuals.filter((f) => !sameFace(face, f))
  return { ...e, individuals: [...rest, { ...face, smooth, even, brighten }] }
}
export function patchValues(edit: Edit, values: Partial<Adjustments>, manual = true): Edit {
  const changed = keys.filter((k) => values[k] !== undefined)
  const next = { ...edit.values, ...values }
  const overrides = edit.manual.filter((k) => !changed.includes(k))
  // Returning a synced value to zero by hand is also a local override.
  if (manual) overrides.push(...changed.filter((k) => next[k] !== edit.values[k] || edit.manual.includes(k)))
  return { ...edit, values: next, manual: overrides }
}

// The exposure response and slider form one override, even if the slider is zero.
export function setSoftExposure(edit: Edit, enabled: boolean): Edit {
  if (!!edit.softExposure === enabled) return edit
  return {
    ...edit,
    softExposure: enabled,
    manual: edit.manual.includes('exposure') ? edit.manual : [...edit.manual, 'exposure'],
  }
}

// Omitted exposure leaves both settings alone. A recipe containing exposure
// without the mode flag (legacy preset or XMP) explicitly means linear light.
export function copyValues(edit: Edit, source: Pick<Preset, 'values' | 'softExposure'>): Edit {
  const next = patchValues(edit, source.values, false)
  if (source.values.exposure !== undefined && !!source.softExposure !== !!edit.softExposure)
    next.softExposure = !!source.softExposure
  return next
}

// Existing libraries have no provenance. Treat their existing effects as manual.
export function isManual(edit: Edit, key: EffectGroup) {
  if (key === 'guard' && edit.guardPaused) return true
  if (key === 'guard' && edit.guard?.automatic) return false
  // Detection, painting and the divider only define where to work. Do not
  // lock the sliders until a value has been set, including a deliberate zero.
  if (key === 'garment' && !garmentKeys.some((k) => k !== 'dyeHue' && edit.garment?.[k] !== undefined))
    return false
  const has =
    key === 'layers'
      ? !!edit.layers?.some(transferable)
      : key === 'complexion'
        ? !!(edit.complexion?.manual || edit.complexion?.strength)
        : !!edit[key]
  return has && !edit.syncedEffects?.includes(key)
}

export function syncGroup<K extends EffectGroup>(edit: Edit, key: K, value: Edit[K]) {
  edit[key] = value
  if (!edit.syncedEffects?.includes(key)) edit.syncedEffects = [...(edit.syncedEffects ?? []), key]
}

export function markManualChanges(before: Edit, edit: Edit): Edit {
  if (!edit.syncedEffects?.length || before.rotation !== edit.rotation || before.mirror !== edit.mirror)
    return edit
  const keep = edit.syncedEffects.filter((k) => {
    // A personal override does not lock the global complexion sliders.
    if (k === 'complexion' && edit.complexion && before.complexion)
      return (
        edit.complexion.strength === before.complexion.strength &&
        edit.complexion.texture === before.complexion.texture
      )
    return edit[k] === before[k]
  })
  if (keep.length === edit.syncedEffects.length) return edit
  return { ...edit, syncedEffects: keep.length ? keep : undefined }
}

export function syncEdit(
  source: Edit,
  target: Edit,
  fields: Key[],
  protect: boolean,
  withMixer = false,
  withCurves = false,
  withLocal = false,
  withLayers = false,
) {
  const patch: Partial<Adjustments> = {}
  for (const k of fields) {
    if (!protect || !target.manual.includes(k)) patch[k] = source.values[k]
  }
  // Face location, crop, and repair marks are specific to the target frame.
  const next = copyValues(target, { values: patch, softExposure: source.softExposure })
  if (withLocal && source.local && (!protect || !isManual(target, 'local')))
    syncGroup(next, 'local', source.local)
  if (withLayers && source.layers?.length && (!protect || !isManual(target, 'layers'))) {
    // A sky, background or clothing matte belongs only to its photograph.
    // Even an explicit overwrite replaces just the portable artwork.
    const shared = source.layers.filter(transferable)
    if (shared.length) {
      const local = target.layers?.filter((layer) => !transferable(layer)) ?? []
      syncGroup(next, 'layers', [...local, ...shared])
    }
  }
  if (withCurves && (!protect || !target.manualCurves)) {
    next.curves = source.curves
    next.manualCurves = false
  }
  if (withMixer && (!protect || !target.manualMixer))
    return { ...next, mixer: source.mixer, manualMixer: false }
  return next
}
export function scaledPreset(p: Preset, percent: number): Preset {
  if (!Number.isFinite(percent) || percent <= 0) return { name: p.name, values: {} }
  percent = Math.min(percent, 100)
  const { keywords: _keywords, ...settings } = p
  if (percent !== 100) {
    delete settings.preview
    delete settings.hubCode
  }
  const portrait = p.portrait && selectPortrait(p.portrait, Object.keys(p.portrait) as PortraitKey[], percent)
  if (portrait && p.independentSides)
    for (const key of legacyLinked) {
      const right = pairs[key]!
      if (p.portrait?.[right] === undefined) delete portrait[right]
    }
  return {
    ...settings,
    portrait,
    curves: scaledCurves(p.curves, percent),
    lut: scaledLut(p.lut, percent),
    develop: p.develop && scaledDevelop(p.develop, percent),
    finish: p.finish && scaledFinish(p.finish, percent),
    garment: p.garment && scaledGarment(p.garment, percent),
    lighting: p.lighting && scaledLighting(p.lighting, percent),
    lens: p.lens && { ...p.lens, strength: Math.round((p.lens.strength * percent) / 100) },
    guard: p.guard,
    detail: p.detail && scaledDetail(p.detail, percent),
    semantic: scaleRegions(p.semantic, percent),
    complexion: p.complexion && {
      ...p.complexion,
      strength: Math.round((p.complexion.strength * percent) / 100),
    },
    background: percent ? p.background : undefined,
    values: scaled(p, percent),
    mixer: p.mixer?.map((m) => ({
      hue: Math.round((m.hue * percent) / 100),
      sat: Math.round((m.sat * percent) / 100),
      lum: Math.round((m.lum * percent) / 100),
    })),
  }
}
export function scaled(preset: Preset, percent: number) {
  const patch: Partial<Adjustments> = {}
  for (const k of keys) {
    const v = preset.values[k]
    if (v !== undefined)
      patch[k] = k === 'exposure' ? Math.round(v * percent) / 100 : Math.round((v * percent) / 100)
  }
  return patch
}
export function sizeOf(photo: Photo, cropped = true) {
  const { rotation, crop } = photo.edit
  const w = rotation % 2 ? photo.height : photo.width
  const h = rotation % 2 ? photo.width : photo.height
  return {
    width: Math.max(1, Math.round(w * (cropped && crop ? crop.w : 1))),
    height: Math.max(1, Math.round(h * (cropped && crop ? crop.h : 1))),
  }
}
export function transform(photo: Photo, rotate: boolean): Edit {
  const e = photo.edit
  const c = e.crop
  const { width, height } = sizeOf(photo, false)
  const scale = rotate ? width / height : 1
  const point = ({ x, y }: { x: number; y: number }) => (rotate ? { x: 1 - y, y: x } : { x: 1 - x, y })
  const local = e.local && { ...e.local }
  if (local?.kind === 'radial') {
    if (rotate) {
      const { x, y, rx, ry } = local
      Object.assign(local, { x: 100 - y, y: x, rx: ry, ry: rx })
    } else {
      local.x = 100 - local.x
      local.angle = -local.angle
    }
  } else if (local?.kind === 'linear') {
    const next = rotate ? local.angle + 90 : 180 - local.angle
    local.angle = ((next + 540) % 360) - 180
  }
  return {
    ...e,
    ...(local ? { local } : {}),
    ...(e.complexion ? { complexion: transformComplexion(e.complexion, rotate) } : {}),
    ...(e.garment ? { garment: transformGarment(e.garment, rotate) } : {}),
    ...(e.semantic ? { semantic: transformSemantic(e.semantic, rotate) } : {}),
    ...(e.lighting ? { lighting: transformLighting(e.lighting, rotate) } : {}),
    ...(e.lens ? { lens: transformLens(e.lens, rotate) } : {}),
    ...(e.guard ? { guard: transformGuard(e.guard, rotate) } : {}),
    ...(e.healing?.length ? { healing: transformHealing(e.healing, rotate) } : {}),
    ...(e.layers?.some((layer) => layer.photoFrame)
      ? {
          layers: e.layers.map((layer) =>
            layer.photoFrame ? reuseLayerImage(layer, transformImageLayer(layer, rotate)) : layer,
          ),
        }
      : {}),
    ...(e.background ? { background: transformBackdrop(e.background, rotate) } : {}),
    ...(e.repair ? { repair: transformRepair(e.repair, rotate) } : {}),
    ...(e.portrait ? { portrait: transformPortrait(e.portrait, point) } : {}),
    rotation: rotate ? (e.rotation + (e.mirror ? 3 : 1)) % 4 : e.rotation,
    mirror: rotate ? e.mirror : !e.mirror,
    spots: e.spots.map((p) => ({ ...p, ...point(p), r: p.r * scale, ...(p.source && { source: point(p.source) }) })),
    warps: e.warps.map((p) => ({
      ...point(p),
      dx: rotate ? -p.dy : -p.dx,
      dy: rotate ? p.dx : p.dy,
      r: p.r * scale,
    })),
    individuals: e.individuals.map((f) => ({ ...f, ...point(f), size: f.size * scale })),
    face: e.face ? { ...point(e.face), size: e.face.size * scale } : null,
    crop: c ? transformRectangle(c, rotate) : null,
  }
}
