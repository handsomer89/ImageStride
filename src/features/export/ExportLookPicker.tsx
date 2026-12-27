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
    <section className="ex-look" aria-label="导出修图预设">
      <label className="ex-field">
        <span>修图预设</span>
        <select
          aria-label="导出时套用预设"
          disabled={locked}
          value={value?.id ?? ''}
          onChange={(event) => {
            const item = groups.flatMap((g) => g.items).find((entry) => entry.id === event.target.value)
            onChange(item && { id: item.id, preset: item.preset, protect: value?.protect ?? true })
          }}
        >
          <option value="">按当前编辑</option>
          {groups.map(({ label, items }) => (
            <optgroup label={label} key={label}>
              {items.map((item) => (
                <option value={item.id} key={item.id}>
                  {item.preset.name}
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
              保留手调
            </label>
            <small>{locked ? '重试沿用此预设' : '仅输出 ' + count + ' 张 · 不改图库'}</small>
          </div>
          <small>包含{presetIncludes(value.preset).join('、')}</small>
          {!!value.preset.cropRatio && (
            <small>
              {ratioLabel(value.preset.cropRatio)} ·{' '}
              {value.protect ? '保留手动裁剪' : '按每张照片的构图中心重新取景'}
            </small>
          )}
          {value.preset.detail && !savedSize && (
            <small className="ex-look-warning">超清以「输出尺寸」为准，当前未使用预设中的放大参数。</small>
          )}
          {!!missing.length && (
            <small className="ex-look-warning" role="status">
              缺少{names.join('、')}。{missingModelNotes(value.preset, missing).details}
              <button type="button" className="ex-models" onClick={() => onModels(missing)}>
                打开模型中心
              </button>
            </small>
          )}
        </>
      )}
    </section>
  )
}
