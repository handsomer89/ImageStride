import { aspectTitle, folderTitle, labelList, presetTitle } from '../presets/display'
import { locale, tr } from '../../i18n/index'
import { useState } from 'react'
import type { Preset } from '../../core/model'
import { presetIncludes } from '../../core/presets/capture'
import { ratioLabel } from '../../core/presets/cropRatio'
import { readShelf, shelfKey } from '../../core/presets/library'
import type { ModelId } from '../../platform/modelTypes'
import { installed } from '../../platform/models'
import { useModels } from '../models/ModelCenter'
import { modelRequirements } from '../presets/RequiredModels'
import { missingModelNotes } from '../presets/modelNotes'
import { exportLooks, type ExportLook } from './exportLook'

type Props = {
  presets: Preset[]
  value?: ExportLook
  onChange: (look?: ExportLook) => void
  locked: boolean
  count: number
  savedSize: boolean
  onModels: (ids: ModelId[]) => void
}

function choices(presets: Preset[]) {
  try {
    return exportLooks(presets, readShelf(localStorage.getItem(shelfKey), presets))
  } catch {
    return exportLooks(presets)
  }
}

export default function ExportLookPicker({
  presets,
  value,
  onChange,
  locked,
  count,
  savedSize,
  onModels,
}: Props) {
  const [groups] = useState(() => choices(presets))
  const { catalog, loaded } = useModels()
  const preset = value?.preset
  const missing = preset && loaded ? modelRequirements(preset).filter((id) => !installed(id)) : []
  const names = missing.map((id) => catalog.find((entry) => entry.id === id)?.name ?? id)
  return (
    <section className="ex-look" aria-label={tr('导出修图预设')}>
      <label className="ex-field">
        <span>{tr('修图预设')}</span>
        <select
          aria-label={tr('导出时套用预设')}
          disabled={locked}
          value={value?.id ?? ''}
          onChange={(event) => {
            const item = groups.flatMap((g) => g.items).find((entry) => entry.id === event.target.value)
            onChange(item && { id: item.id, preset: item.preset, protect: value?.protect ?? true })
          }}
        >
          <option value="">{tr('按当前编辑')}</option>
          {groups.map(({ label, items }) => (
            <optgroup label={folderTitle(label, items)} key={label}>
              {items.map((item) => (
                <option value={item.id} key={item.id}>
                  {presetTitle(item.preset)}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
      </label>
      {value && (
        <>
          <div className="ex-look-scope">
            <label>
              <input
                type="checkbox"
                disabled={locked}
                checked={value.protect}
                onChange={(event) => onChange({ ...value, protect: event.target.checked })}
              />
              {tr('保留手调')}
            </label>
            <small>{locked ? tr('重试沿用此预设') : tr('仅输出 {0} 张 · 不改图库', count)}</small>
          </div>
          <small>{tr('包含{0}', labelList(presetIncludes(value.preset)))}</small>
          {!!value.preset.cropRatio && (
            <small>
              {aspectTitle(ratioLabel(value.preset.cropRatio))} ·{' '}
              {value.protect ? tr('保留手动裁剪') : tr('按每张照片的构图中心重新取景')}
            </small>
          )}
          {value.preset.detail && !savedSize && (
            <small className="ex-look-warning">{tr('超清以「输出尺寸」为准，当前未使用预设中的放大参数。')}</small>
          )}
          {!!missing.length && (
            <small className="ex-look-warning" role="status">
              {tr('缺少{0}。{1}', labelList(names), missingModelNotes(value.preset, missing).details)}
              {locale() === 'en-US' && ' '}
              <button type="button" className="ex-models" onClick={() => onModels(missing)}>
                {tr('打开模型中心')}
              </button>
            </small>
          )}
        </>
      )}
    </section>
  )
}
