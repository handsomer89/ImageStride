import { groupActive, primaries, type Zone } from '../../engine/finishing/settings.ts'
import { wheels } from '../../engine/finishing/xmp.ts'
import { presetFileName, serializePreset, xmpCurveChannels } from '../presetFiles.ts'
import type { Preset, Key } from '../model.ts'

const fields = {
  temp: 'IncrementalTemperature',
  tint: 'IncrementalTint',
  exposure: 'Exposure2012',
  contrast: 'Contrast2012',
  highlights: 'Highlights2012',
  shadows: 'Shadows2012',
  whites: 'Whites2012',
  blacks: 'Blacks2012',
  vibrance: 'Vibrance',
  saturation: 'Saturation',
  grain: 'GrainAmount',
} satisfies Partial<Record<Key, string>>
const bands = ['Red', 'Orange', 'Yellow', 'Green', 'Aqua', 'Blue', 'Purple', 'Magenta']
const cap = (text: string) => text[0].toUpperCase() + text.slice(1)
const xml = (text: string) =>
  text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;')

// Portable colour controls only. Do not embed image data, local identifiers,
// model instructions or an opaque copy of the ImageStride recipe in XMP.
export function xmpExport(input: Preset) {
  const p: Preset = JSON.parse(serializePreset(input)).preset
  const values = p.values
  const included = new Set<string>()
  const skipped = new Set<string>()
  const assignments: string[] = []
  const curves: string[] = []
  function field(section: string, key: string, value: number | undefined) {
    if (value === undefined) return
    included.add(section)
    assignments.push('crs:' + key + '="' + value + '"')
  }
  for (const key of Object.keys(fields) as (keyof typeof fields)[]) {
    field(
      key === 'temp' || key === 'tint' ? '相对白平衡' : key === 'grain' ? '颗粒' : '基础影调与色彩',
      fields[key],
      values[key],
    )
  }
  if (values.vignette !== undefined) field('暗角', 'PostCropVignetteAmount', -values.vignette)
  if (p.softExposure) skipped.add('柔和曝光曲线（仅写入曝光值）')

  const d = p.develop
  if (d?.profile?.amount) skipped.add('RAW 影调配置')
  if (d?.recover) skipped.add('RAW 高光保护')
  if (d?.blotches) skipped.add('减少彩斑')
  if (d?.brightDetail) skipped.add('亮部细节')
  if (d && (d.luminance || d.colorNoise)) {
    field('经典降噪', 'LuminanceSmoothing', d.luminance)
    field('经典降噪', 'LuminanceNoiseReductionDetail', d.luminanceDetail)
    field('经典降噪', 'LuminanceNoiseReductionContrast', d.luminanceContrast)
    field('经典降噪', 'ColorNoiseReduction', d.colorNoise)
    field('经典降噪', 'ColorNoiseReductionDetail', d.colorDetail)
    field('经典降噪', 'ColorNoiseReductionSmoothness', d.colorSmoothness)
  }
  if (d && (d.texture || d.clarity || d.dehaze)) {
    field('纹理与清晰度', 'Texture', d.texture)
    field('纹理与清晰度', 'Clarity2012', d.clarity)
    field('纹理与清晰度', 'Dehaze', d.dehaze)
  }
  if (d?.amount) {
    field('细节锐化', 'Sharpness', d.amount)
    field('细节锐化', 'SharpenRadius', d.radius)
    field('细节锐化', 'SharpenDetail', d.sharpenDetail)
    field('细节锐化', 'SharpenEdgeMasking', d.masking)
    if (values.sharpness) skipped.add('单独的质感锐化')
  } else field('锐化', 'Sharpness', values.sharpness)
  if (d?.fbdd || d?.neural) skipped.add('解码降噪与 AI 降噪')
  p.mixer?.forEach(({ hue, sat, lum }, i) => {
    field('HSL', 'HueAdjustment' + bands[i], hue)
    field('HSL', 'SaturationAdjustment' + bands[i], sat)
    field('HSL', 'LuminanceAdjustment' + bands[i], lum)
  })
  if (p.curves?.luma) skipped.add('明度曲线')
  for (const [key, suffix] of xmpCurveChannels) {
    const points = p.curves?.[key]
    if (!points) continue
    included.add('曲线')
    const name = 'crs:ToneCurvePV2012' + suffix
    const seq = points.map(([x, y]) => '<rdf:li>' + x + ', ' + y + '</rdf:li>').join('')
    curves.push('<' + name + '><rdf:Seq>' + seq + '</rdf:Seq></' + name + '>')
  }

  const finish = p.finish
  if (finish?.enabled && finish.strength) {
    const amount = (n: number) => Math.round((n * finish.strength) / 100)
    if (groupActive.grade(finish)) {
      const { grade } = finish
      for (const zone of Object.keys(wheels) as Zone[]) {
        const [h, s, l] = wheels[zone]
        field('颜色分级', h, grade[zone].hue)
        field('颜色分级', s, amount(grade[zone].saturation))
        field('颜色分级', l, amount(grade[zone].luminance))
      }
      field('颜色分级', 'SplitToningBalance', grade.balance)
      field('颜色分级', 'ColorGradeBlending', grade.blend)
    }
    if (groupActive.calibration(finish)) {
      for (const key of primaries) {
        field('原色校准', cap(key) + 'Hue', amount(finish.calibration[key].hue))
        field('原色校准', cap(key) + 'Saturation', amount(finish.calibration[key].saturation))
      }
      field('原色校准', 'ShadowTint', amount(finish.calibration.shadowTint))
    }
    if (groupActive.levels(finish)) skipped.add('色阶')
    if (groupActive.selective(finish)) skipped.add('可选颜色')
    if (groupActive.post(finish)) skipped.add('独立后调色')
  }
  if (
    p.portrait ||
    p.repair ||
    p.complexion ||
    p.guard ||
    values.even !== undefined ||
    values.smooth !== undefined ||
    values.brighten !== undefined
  )
    skipped.add('人像精修')
  if (p.semantic) skipped.add('智能选区')
  if (p.cropRatio) skipped.add('裁剪比例')
  if (p.garment) skipped.add('衣物调整')
  if (p.background) skipped.add('背景')
  if (p.lut) skipped.add('LUT')
  if (p.lighting) skipped.add('灯光')
  if (p.lens) skipped.add('景深')
  if (p.detail) skipped.add('超清')

  const file = presetFileName(p).replace(/\.islook$/, '.xmp')
  // A new, unrelated resource identifier. No photo or library ID is reused.
  const uuid = crypto.randomUUID().replaceAll('-', '').toUpperCase()
  const text = included.size
    ? [
        '<x:xmpmeta xmlns:x="adobe:ns:meta/">',
        '<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">',
        '<rdf:Description xmlns:crs="http://ns.adobe.com/camera-raw-settings/1.0/" rdf:about=""',
        'crs:PresetType="Normal" crs:UUID="' + uuid + '" crs:ProcessVersion="11.0"',
        'crs:SupportsColor="True" crs:SupportsNormalDynamicRange="True" crs:HasSettings="True"',
        ...assignments,
        '>',
        '<crs:Name><rdf:Alt><rdf:li xml:lang="x-default">' + xml(p.name) + '</rdf:li></rdf:Alt></crs:Name>',
        ...curves,
        '</rdf:Description>',
        '</rdf:RDF>',
        '</x:xmpmeta>',
      ].join('\n')
    : undefined
  return { file, text, included: [...included], skipped: [...skipped] }
}
