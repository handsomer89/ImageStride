import type { Preset } from '../model.ts'
import { presetIncludes } from './capture.ts'

export const keywordLimit = 12
export const keywordLengthLimit = 16
export const keywordSeparators = /[\s,，、;；#＃]+/u

// Keep the spelling of the first occurrence. Ignore invalid entries instead
// of truncating a path or a long word into a different, apparently valid tag.
export function normalizeKeywords(raw: unknown): string[] {
  const result: string[] = []
  const seen = new Set<string>()
  for (const input of Array.isArray(raw) ? raw : [raw]) {
    if (typeof input !== 'string') continue
    for (const word of input.split(keywordSeparators)) {
      if (!word || word.length > keywordLengthLimit * 2 || [...word].length > keywordLengthLimit) continue
      if (/[\p{Cc}\p{Cf}\p{Cs}<>\\/:|?*"]|^\.+$|\bwww\./iu.test(word)) continue
      const key = word.toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      result.push(word)
      if (result.length === keywordLimit) return result
    }
  }
  return result
}

// Suggestions are derived from the public recipe only. Never read photo
// metadata or use existing keywords as inputs when regenerating them.
export function suggestKeywords(preset: Preset, folder?: string): string[] {
  const { values, develop, portrait } = preset
  const sections = presetIncludes(preset)
  const name = preset.name.replace(/ \(\d+\)$/, '').replace(/^练习\s*·\s*/, '')
  const words = [name]
  if (folder && folder !== '未分类' && folder !== '一键出片') words.push(folder)
  const subjects = name.match(/婚纱|婚礼|婚宴|白纱|礼服|合照|合影|人像|写真|儿童|旅拍|户外|室内|夜景|逆光|夕阳|落日|胶片|柔光/gu)
  if (subjects) words.push(...subjects)
  if (sections.some((s) => ['皮肤调整', '五官', '身形'].includes(s))) words.push('人像')
  if (values.saturation === -100) words.push('黑白')
  else if (values.temp) words.push(values.temp > 0 ? '暖调' : '冷调')
  if (values.grain) words.push('颗粒')
  if (values.smooth || portrait?.frequency || portrait?.neutralGray) words.push('磨皮')
  if (values.even || preset.complexion) words.push('匀肤')
  if (portrait?.acne || portrait?.spots) words.push('祛瑕')
  if (develop?.recover || develop?.profile || develop?.fbdd) words.push('RAW')
  if (develop?.neural || develop?.fbdd || develop?.luminance || develop?.colorNoise || develop?.blotches)
    words.push('降噪')
  if (preset.background) words.push('抠图', '换底')
  if (preset.lut) words.push('LUT')
  if (preset.mixer) words.push('HSL')
  for (const section of sections)
    words.push(section === '基础调色' ? '调色' : section === '皮肤调整' ? '肤色' : section)
  return normalizeKeywords(words).filter((word) => /[\p{L}\p{N}]/u.test(word))
}
