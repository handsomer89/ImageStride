import { groups, keys, labels, sameFace, type Edit, type Key, type Preset } from '../model.ts'
import { hasSingleLeft, portraitPresetGroups } from './sections.ts'
import { captureRatio, ratioLabel } from './cropRatio.ts'
import { channels } from '../../engine/curves.ts'
import { hasDevelop } from '../../engine/develop/settings.ts'
import { profileLabels } from '../../engine/develop/profile.ts'
import { hasFinish } from '../../engine/finishing/settings.ts'
import { garmentConfig, garmentKeys, garmentLabels, hasGarment } from '../../engine/garment/settings.ts'
import { guardConfig } from '../../engine/guard/mask.ts'
import { lensConfig } from '../../engine/depth/lens.ts'
import { hasLighting, lightingConfig } from '../../engine/lighting/settings.ts'
import { faceArea } from '../../engine/matching/alignment.ts'
import { backdropConfig } from '../../engine/masks/background.ts'
import {
  hasRegion,
  localRetouchKeys,
  localRetouchLabels,
  regionConfig,
  targetName,
} from '../../engine/masks/semantic.ts'
import { repairFor } from '../../engine/portrait/repair.ts'
import { valuesFor } from '../../engine/portrait/settings.ts'
import {
  bodyKeys,
  keyNames,
  legacyLinked,
  pairs,
  portraitKeys,
  shapeKeys,
  type Body,
  type PortraitKey,
  type PortraitPatch,
  type Shape,
} from '../../engine/portrait/types.ts'

// Indices belong only to the source photo. Never include them, landmarks or
// generated patches in a captured preset. The caller explicitly picks a person.
export type CaptureOptions = { person?: number; body?: number; aspect?: number; includeCrop?: boolean }

function scope(edit: Edit, options: CaptureOptions) {
  const points = edit.portrait?.landmarks
  const face = options.person
  const body = options.body
  const row = face === undefined ? undefined : points?.faces[face]
  const area = row && faceArea(row, options.aspect ?? 1)
  const matches = area ? edit.individuals.filter((entry) => sameFace(entry, area)) : []
  return {
    face: row ? face : undefined,
    body: body !== undefined && points?.bodies[body] ? body : undefined,
    skin: matches.length === 1 ? matches[0] : undefined,
  }
}

const skinKeys = groups[4].keys
const isSkin = (key: Key) => skinKeys.includes(key)
const isBody = (key: PortraitKey) => bodyKeys.includes(key as keyof Body)
const portraitSection = (key: PortraitKey) =>
  isBody(key) ? '身形' : shapeKeys.includes(key as keyof Shape) ? '五官' : '皮肤调整'

function capturePortrait(edit: Edit, { face, body }: ReturnType<typeof scope>) {
  const state = edit.portrait
  if (!state) return
  const ownFace = face === undefined ? undefined : state.people[face]
  const ownBody = body === undefined ? undefined : state.bodies[body]
  const values = valuesFor(state, { face, body })
  const patch: PortraitPatch = {}
  for (const k of portraitKeys) {
    // A personal zero can deliberately cancel a common value. Omitting it
    // resurrects that value on the next photo, especially on paired controls.
    const own = isBody(k) ? ownBody : ownFace
    if (values[k] || own?.[k] !== undefined) patch[k] = values[k]
  }
  for (const key of portraitKeys) {
    const right = pairs[key]
    if (!right || (patch[key] === undefined && patch[right] === undefined)) continue
    const own = isBody(key) ? ownBody : ownFace
    if (
      legacyLinked.some((left) => left === key) ||
      own?.[right] !== undefined ||
      state.values[right] !== undefined
    )
      patch[right] = values[right]
    if (own?.[key] !== undefined || state.values[key] !== undefined) patch[key] = values[key]
  }
  if (Object.keys(patch).length) return patch
}

export function capturePreset(edit: Edit, name: string, options: CaptureOptions = {}): Preset {
  const selected = scope(edit, options)
  const p: Preset = { name, values: {} }
  if (options.includeCrop && options.aspect) {
    const ratio = captureRatio(options.aspect, edit.crop)
    if (ratio) p.cropRatio = ratio
  }
  for (const key of keys) if (edit.values[key] !== 0) p.values[key] = edit.values[key]
  if (p.values.exposure !== undefined && edit.softExposure) p.softExposure = true
  if (selected.skin) {
    const { smooth, even, brighten } = selected.skin
    for (const [k, v] of Object.entries({ smooth, even, brighten })) {
      const key = k as Key
      if (v || edit.values[key] !== v) p.values[key] = v
    }
  }
  const portrait = capturePortrait(edit, selected)
  if (portrait) {
    p.portrait = portrait
    if (portrait.acne !== undefined || portrait.spots !== undefined)
      p.repair = repairFor(edit.repair, selected.face ?? null)
  }
  const ownTone = selected.face === undefined ? undefined : edit.complexion?.people?.[selected.face]
  const tone = ownTone ?? edit.complexion
  if (tone && (tone.strength || ownTone)) p.complexion = { strength: tone.strength, texture: tone.texture }
  if (edit.garment && hasGarment(edit.garment)) p.garment = garmentConfig(edit.garment)
  if (edit.guard?.enabled && edit.guard.strength) p.guard = guardConfig(edit.guard)
  if (edit.develop && hasDevelop(edit.develop)) p.develop = { ...edit.develop }
  if (edit.finish && hasFinish(edit.finish)) p.finish = structuredClone(edit.finish)
  if (edit.lighting && hasLighting(edit.lighting)) p.lighting = lightingConfig(edit.lighting)
  if (edit.lens?.enabled && edit.lens.strength) p.lens = lensConfig(edit.lens)
  if (edit.mixer?.some((m) => m.hue || m.lum || m.sat))
    p.mixer = edit.mixer.map(({ hue, sat, lum }) => ({ hue, sat, lum }))
  if (edit.curves) {
    for (const channel of channels) {
      const curve = edit.curves[channel]
      if (curve?.length && (curve[0][0] || curve.at(-1)![0] !== 255 || curve.some(([x, y]) => x !== y))) {
        p.curves ??= {}
        p.curves[channel] = curve.map(([x, y]) => [x, y])
      }
    }
  }
  if (edit.lut?.enabled && edit.lut.strength) {
    const { libraryId: _id, ...lut } = edit.lut
    p.lut = lut
  }
  if (edit.detail) p.detail = structuredClone(edit.detail)
  const layers = edit.semantic?.layers.filter(hasRegion).map(regionConfig)
  if (layers?.length) p.semantic = layers
  if (edit.background && edit.background.mode !== 'image') p.background = backdropConfig(edit.background)
  return p
}

export function captureOmissions(edit: Edit, options: CaptureOptions = {}): string[] {
  const { face, body, skin } = scope(edit, options)
  const others = (values?: Record<number, unknown>, selected?: number) =>
    Object.keys(values ?? {}).some((key) => Number(key) !== selected)
  const omitted: string[] = []
  if (
    others(edit.portrait?.people, face) ||
    others(edit.portrait?.bodies, body) ||
    others(edit.repair?.people, face) ||
    others(edit.complexion?.people, face) ||
    edit.individuals.some((entry) => entry !== skin)
  )
    omitted.push(face !== undefined || body !== undefined ? '其他人的单独调整' : '单人调整')
  if (edit.spots.length || edit.healing?.length) omitted.push('点修和手动修补')
  if (edit.warps.length) omitted.push('手动液化')
  if (edit.crop) omitted.push('裁剪位置与范围')
  if (edit.rotation || edit.mirror) omitted.push('旋转和翻转')
  if (edit.local) omitted.push('局部渐变')
  if (edit.background?.mode === 'image') omitted.push('自定义背景图')
  if (edit.layers?.length) omitted.push('创意图层')
  if (edit.garment?.divider?.position !== undefined) omitted.push('衣物手动分界')
  if (
    edit.semantic?.layers.some((layer) => layer.custom) ||
    edit.guard?.freeze ||
    edit.garment?.custom ||
    edit.lens?.paint
  )
    omitted.push('手绘选区与冻结区')
  return omitted
}

// One set of section names drives discovery, the application checklist and
// its actual filtering. Presence checks include a deliberately saved zero.
const sections = {
  mixer: '混色',
  curves: '曲线',
  lut: '滤镜',
  develop: '调色细节',
  finish: '后调色',
  repair: '皮肤调整',
  complexion: '皮肤调整',
  garment: '衣物',
  guard: '液化保护',
  lighting: '光影',
  lens: '镜头虚化',
  semantic: '智能选区',
  background: '背景',
  cropRatio: '裁剪比例',
  detail: '超清',
} as const satisfies Record<
  Exclude<
    keyof Preset,
    'name' | 'values' | 'preview' | 'keywords' | 'hubCode' | 'softExposure' | 'portrait' | 'independentSides'
  >,
  string
>
const sectionKeys = Object.keys(sections) as (keyof typeof sections)[]
const order = [
  '基础调色',
  '混色',
  '曲线',
  '滤镜',
  '调色细节',
  '后调色',
  '皮肤调整',
  '五官',
  '身形',
  '衣物',
  '液化保护',
  '光影',
  '镜头虚化',
  '智能选区',
  '背景',
  '裁剪比例',
  '超清',
] as const
const basicSection = (key: Key) => (isSkin(key) ? '皮肤调整' : '基础调色')

export function presetIncludes(preset: Preset): string[] {
  const found = new Set<string>()
  for (const key of keys) if (preset.values[key] !== undefined) found.add(basicSection(key))
  if (preset.portrait)
    for (const key of portraitKeys) if (preset.portrait[key] !== undefined) found.add(portraitSection(key))
  for (const key of sectionKeys) if (preset[key] !== undefined) found.add(sections[key])
  return order.filter((section) => found.has(section))
}

export function selectPresetParts(preset: Preset, selected: readonly string[]): Preset {
  const result: Preset = { name: preset.name, values: {} }
  const keep = new Set(selected)
  for (const key of keys)
    if (preset.values[key] !== undefined && keep.has(basicSection(key)))
      result.values[key] = preset.values[key]
  if (result.values.exposure !== undefined && preset.softExposure !== undefined)
    result.softExposure = preset.softExposure
  if (preset.portrait)
    for (const key of portraitKeys) {
      if (preset.portrait[key] === undefined || !keep.has(portraitSection(key))) continue
      result.portrait ??= {}
      result.portrait[key] = preset.portrait[key]
    }
  if (preset.independentSides && hasSingleLeft(result.portrait)) result.independentSides = true
  for (const key of sectionKeys)
    if (preset[key] !== undefined && keep.has(sections[key])) Object.assign(result, { [key]: preset[key] })
  return result
}

export function presetKeywords(p: Preset) {
  const include = presetIncludes(p)
  const terms = [
    ...include,
    ...keys.filter((k) => p.values[k] !== undefined).map((k) => labels[k]),
    ...portraitKeys.filter((k) => p.portrait?.[k] !== undefined).map((k) => keyNames[k]),
    ...garmentKeys.filter((k) => p.garment?.[k] !== undefined).map((k) => garmentLabels[k]),
  ]
  if (include.includes('五官')) terms.push('脸型五官 人脸优化 面部重塑')
  if (include.includes('身形')) terms.push('体型体态 姿态 全身美型')
  if (include.includes('皮肤调整')) terms.push('肤色 美肤 皮肤精修')
  for (const section of portraitPresetGroups)
    if (section.keys.some((key) => p.portrait?.[key] !== undefined)) terms.push(section.title)
  if (p.portrait?.smile) terms.push('表情 神态')
  if (p.garment) terms.push('服饰 服装 衣服 衣物精修')
  if (p.guard) terms.push('液化背景修复 背景保护')
  if (p.cropRatio) {
    const label = ratioLabel(p.cropRatio)
    terms.push('构图 宽高比', label, label.replace('∶', ':'))
  }
  if (p.lighting) terms.push('光影重塑 打光')
  if (p.complexion) terms.push('AI 匀肤')
  if (p.repair?.mode && p.repair.mode !== 'classic') terms.push('AI 祛瑕')
  if (p.mixer) terms.push('HSL')
  if (p.curves?.luma) terms.push('明度曲线')
  if (p.lut) terms.push('LUT')
  if (p.develop) {
    const d = p.develop
    if (d.profile) terms.push('RAW 影调配置 ' + profileLabels[d.profile.kind])
    if (d.recover) terms.push('RAW 高光保护')
    if (d.neural || d.fbdd || d.luminance || d.colorNoise || d.blotches) terms.push('降噪 去噪')
    if (d.blotches) terms.push('减少彩斑 低频彩噪 色斑')
    if (d.brightDetail) terms.push('亮部细节 白衣层次')
    if (d.neural) terms.push('AI 降噪')
    if (d.amount) terms.push('锐化')
    if (d.clarity) terms.push('清晰度')
    if (d.dehaze) terms.push('去雾')
  }
  for (const layer of p.semantic ?? []) {
    const bits = layer.invert ? 63 ^ layer.bits : layer.bits
    if (bits) terms.push(targetName(bits))
    if (bits & 16) terms.push('衣物')
    for (const key of localRetouchKeys) if (layer[key]) terms.push(localRetouchLabels[key])
  }
  return terms.join(' ')
}
