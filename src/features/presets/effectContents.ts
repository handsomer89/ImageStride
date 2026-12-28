import { tr } from '../../i18n/index.ts'
import { labelList, compoundLabel, effectLabel } from './display.ts'
import { keys, labels, type Preset } from '../../core/model.ts'
import { presetIncludes, selectPresetParts } from '../../core/presets/capture.ts'
import { ratioLabel } from '../../core/presets/cropRatio.ts'
import { channels } from '../../engine/curves.ts'
import { profileLabels } from '../../engine/develop/profile.ts'
import { lensShapes } from '../../engine/depth/lens.ts'
import { groupActive, type FinishGroup } from '../../engine/finishing/settings.ts'
import { garmentKeys, garmentLabels, garmentRanges } from '../../engine/garment/settings.ts'
import { localRetouchKeys, localRetouchLabels, targetName } from '../../engine/masks/semantic.ts'
import { cutoutLabels } from '../../engine/masks/cutout.ts'
import { colorNames } from '../../engine/mixer.ts'
import { keyNames, pairs, portraitKeys, type PortraitKey } from '../../engine/portrait/types.ts'

const pairLeft = new Map(portraitKeys.flatMap((k) => (pairs[k] ? [[pairs[k]!, k] as const] : [])))
const finishGroupNames: Record<FinishGroup, string> = {
  levels: '色阶',
  post: '影调',
  calibration: '校准',
  selective: '可选颜色',
  grade: '颜色分级',
}
const channelNames = { rgb: 'RGB', luma: '明度曲线', red: '红', green: '绿', blue: '蓝' }
const n = (x: number) => (x > 0 ? '+' + x : String(x))

function portraitValues(p: NonNullable<Preset['portrait']>) {
  const all: string[] = []
  for (const k of portraitKeys) {
    const value = p[k]
    if (value === undefined) continue
    const left = pairLeft.get(k as PortraitKey)
    if (left && p[left] === value) continue
    const right = pairs[k]
    const label = right && p[right] !== value ? compoundLabel(keyNames[k]) + tr(' · 左') : compoundLabel(keyNames[k])
    all.push(label + ' ' + value)
  }
  return all
}

// Summarize only numeric settings and known labels. Never expand a LUT
// payload, image, file path or local model directory in the effects list.
export function describePart(p: Preset): string[] {
  const parts: string[] = []
  for (const k of keys) {
    const v = p.values[k]
    if (v !== undefined) parts.push(tr(labels[k]) + ' ' + n(v))
  }
  if (p.values.exposure !== undefined) parts.push(p.softExposure ? '柔和曝光' : '线性曝光')
  if (p.portrait) parts.push(...portraitValues(p.portrait))
  if (p.repair)
    parts.push(
      tr({ classic: '经典祛瑕', neural: 'AI 祛瑕', hybrid: '混合祛瑕' }[p.repair.mode]) +
        (p.repair.protect ? tr('，保留深色痣') : ''),
    )
  if (p.complexion) parts.push(tr('AI 匀肤') + ' ' + p.complexion.strength, tr('肌理保留') + ' ' + p.complexion.texture)
  if (p.mixer) {
    const modified = p.mixer.flatMap((v, i) => (v.hue || v.lum || v.sat ? [colorNames[i]] : []))
    parts.push(modified.length ? 'HSL · ' + labelList(modified) : '还原 HSL')
  }
  if (p.curves)
    for (const k of channels) {
      const line = p.curves[k]
      if (line) parts.push(tr('{0} {1} 个点', tr(channelNames[k]), line.length))
    }
  if (p.lut) parts.push(tr('3D LUT · {0} 阶', p.lut.size), tr('强度') + ' ' + p.lut.strength + '%')
  if (p.develop) {
    const d = p.develop
    if (d.profile) parts.push(tr('仅 RAW · ') + tr(profileLabels[d.profile.kind]) + ' ' + d.profile.amount + '%')
    if (d.recover) parts.push('仅 RAW · 高光保护')
    if (d.fbdd) parts.push(tr('RAW 去噪 {0} 档', d.fbdd))
    if (d.neural) parts.push((d.model === 'drunet' ? 'DRUNet' : 'NAFNet') + ' ' + d.neural)
    if (d.luminance) parts.push(tr('明度降噪') + ' ' + d.luminance)
    if (d.colorNoise) parts.push(tr('颜色降噪') + ' ' + d.colorNoise)
    if (d.blotches) parts.push(tr('减少彩斑') + ' ' + d.blotches)
    if (d.amount) parts.push(tr('锐化') + ' ' + d.amount)
    if (d.brightDetail) parts.push(tr('亮部细节') + ' ' + d.brightDetail)
    if (d.texture) parts.push(tr('纹理') + ' ' + n(d.texture))
    if (d.clarity) parts.push(tr('清晰度') + ' ' + n(d.clarity))
    if (d.dehaze) parts.push(tr('去除薄雾') + ' ' + n(d.dehaze))
  }
  if (p.finish) {
    const f = p.finish
    for (const k of Object.keys(groupActive) as FinishGroup[])
      if (groupActive[k](f)) parts.push(finishGroupNames[k])
    parts.push(f.enabled ? tr('强度') + ' ' + f.strength + '%' : '未启用')
  }
  if (p.garment) {
    const g = p.garment
    parts.push(tr(garmentRanges[g.range ?? 'all'] + '衣物'))
    for (const key of garmentKeys) if (g[key] !== undefined) parts.push(tr(garmentLabels[key]) + ' ' + g[key])
  }
  if (p.guard)
    parts.push(cutoutLabels[p.guard.quality], tr('背景保护') + ' ' + p.guard.strength)
  if (p.lighting)
    parts.push(
      tr('{0} 盏灯', p.lighting.lights.filter((l) => l.enabled).length),
      p.lighting.useDepth ? '深度重建' : '经典打光',
      tr('强度') + ' ' + p.lighting.strength,
    )
  if (p.lens)
    parts.push(lensShapes[p.lens.aperture], p.lens.auto ? '自动对焦' : '手动景深', tr('虚化') + ' ' + p.lens.strength)
  for (const layer of p.semantic ?? []) {
    parts.push(
      (layer.invert ? tr('反选 · ') : '') +
        effectLabel(targetName(layer.bits)) +
        ' ' +
        (layer.enabled ? layer.opacity + '%' : tr('未启用')),
    )
    for (const key of localRetouchKeys) if (layer[key]) parts.push(tr(localRetouchLabels[key]) + ' ' + layer[key])
  }
  if (p.background)
    parts.push(
      { blur: '虚化', solid: '纯色', gradient: '渐变', transparent: '透明', image: '底图' }[
        p.background.mode
      ],
      cutoutLabels[p.background.quality],
    )
  if (p.cropRatio) parts.push(compoundLabel(ratioLabel(p.cropRatio)), '按目标照片重新取景')
  if (p.detail)
    parts.push(
      '导出 2 倍',
      p.detail.model === 'bicubic' ? '经典插值' : p.detail.model === 'quick' ? 'QuickSRNet' : 'Real-ESRGAN',
      p.detail.regions ? '分区增强' : tr('强度') + ' ' + p.detail.strength + '%',
    )
  return parts.map((part) => tr(part))
}

export const recipeDetails = (preset: Preset) =>
  presetIncludes(preset).map((label) => {
    const part = selectPresetParts(preset, [label])
    return { label, part, contents: describePart(part) }
  })

export function compactSummary(sections: string[]) {
  // Prioritize geometry and retouching in the short summary.
  const priority = ['裁剪比例', '五官', '身形', '衣物', '皮肤调整', '调色细节']
  const labels = [...new Set([...priority.filter((s) => sections.includes(s)), ...sections])]
  return labelList(labels.slice(0, 3)) + (labels.length > 3 ? tr(' 等 {0} 组', labels.length) : '')
}
