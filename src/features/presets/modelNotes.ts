import { locale, tr } from '../../i18n/index.ts'
import type { Preset } from '../../core/model'
import type { ModelId } from '../../platform/modelTypes'
import { hasGarment } from '../../engine/garment/settings.ts'

// Only describe a fallback for the requested method. A pure AI repair cannot
// silently become classic repair. Reuse applies to the same photo only.
export function missingModelNotes(preset: Preset, missing: readonly ModelId[]) {
  const noise = !!preset.develop?.neural && missing.includes(preset.develop.model ?? 'denoise')
  const mixed =
    missing.includes('abpn') &&
    preset.repair?.mode === 'hybrid' &&
    !!(preset.portrait?.acne || preset.portrait?.spots)
  const semantic =
    missing.includes('segment') &&
    (preset.semantic?.length ||
      hasGarment(preset.garment) ||
      preset.background?.quality === 'semantic' ||
      preset.guard?.quality === 'semantic')
  const matte = [preset.background?.quality, preset.guard?.quality].some(
    (id) => id && id !== 'semantic' && missing.includes(id),
  )
  const compact: string[] = []
  const details: string[] = []
  if (noise) details.push('AI 降噪自动改用经典降噪。')
  if (mixed) details.push('混合祛瑕在已定位的人脸上可保留经典修补。')
  if (noise && mixed) compact.push('降噪、混合祛瑕可用经典算法')
  else if (noise) compact.push('自动改用经典降噪')
  else if (mixed) compact.push('混合祛瑕可用经典修补')
  if (semantic || matte) {
    compact.push('可复用已有选区')
    details.push('可复用本张照片已有的相应选区。')
  }
  if (
    missing.some((id) => !(noise && id === (preset.develop?.model ?? 'denoise')) && !(mixed && id === 'abpn'))
  ) {
    details.push('无法计算的步骤会跳过。')
  }
  return {
    short: compact.map((label) => tr(label)).join(' · ') || tr('仅应用可用效果'),
    details: details.map((label) => tr(label)).join(locale() === 'zh-CN' ? '' : ' '),
  }
}
