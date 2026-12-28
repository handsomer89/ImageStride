import { tr } from '../../i18n/index.ts'
import type { Preset } from '../../core/model.ts'
import { uniquePresetName } from '../../core/presetFiles.ts'
import { validLabel } from '../../core/presets/library.ts'

export type PresetName = { name: string; error?: string; notice?: string }

export function checkPresetName(value: string, presets: Preset[] = []): PresetName {
  const requested = value.trim()
  if (!requested) return value ? { name: '', error: '请输入预设名称。' } : { name: '' }
  // Keep local names compatible with sharing, including truncated UTF-16 text
  // pasted into a maxLength input. Whole emoji are fine.
  if (!validLabel(requested) || /[\ud800-\udfff]/u.test(requested)) {
    return { name: '', error: '请用 1–20 字命名，不要包含路径符号或链接。' }
  }
  const name = uniquePresetName(requested, presets)
  if (name !== requested) return { name, notice: tr('已有同名预设，将另存为「{0}」。', name) }
  return { name }
}
