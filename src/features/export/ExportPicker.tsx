import { tr } from '../../i18n/index'
import { BookmarkPlus, RotateCcw, Trash2 } from 'lucide-react'
import { useState } from 'react'
import {
  builtins,
  presetName,
  settingsForExport,
  unavailable,
  type ExportLibrary,
  type ExportSettings,
} from './exportPresets'

type Props = {
  library: ExportLibrary
  settings?: ExportSettings
  options: Parameters<typeof unavailable>[1]
  blocked: boolean
  transparent: boolean
  update: (value: ExportLibrary) => boolean
  apply: (settings: ExportSettings) => void
}

export default function ExportPicker({
  library,
  settings,
  options,
  blocked,
  transparent,
  update,
  apply,
}: Props) {
  const [mode, setMode] = useState<'pick' | 'save' | 'remove'>('pick')
  const [draft, setDraft] = useState('')
  const [chosen, setChosen] = useState('')
  const [warning, setWarning] = useState('')
  const [unusable, setUnusable] = useState('')
  const { presets, last } = library
  const defaults = transparent
    ? builtins.filter((p) => p.settings.format === 'image/png' || p.settings.size === 'edge')
    : builtins
  const choices = [...presets, ...defaults]
  const matches = (value: ExportSettings) =>
    !!settings &&
    JSON.stringify(settings) ===
      JSON.stringify(
        settingsForExport({
          ...value,
          format: transparent ? 'image/png' : value.format,
        }),
      )
  const selected =
    choices.find((p) => p.name === chosen && matches(p.settings)) ?? defaults.find((p) => matches(p.settings))
  const name = presetName(draft)
  const replace = presets.some((entry) => entry.name.toLowerCase() === name.toLowerCase())

  function close() {
    setMode('pick')
    setWarning('')
    setUnusable('')
  }
  function choose(value: ExportSettings, label = '') {
    const reason = transparent && value.precision
      ? '高精度方案不支持透明区域'
      : unavailable(value, options)
    if (reason) {
      setUnusable(presets.find((p) => p.name === label)?.name ?? '')
      setWarning(tr('{0}，当前参数未更改', tr(reason)))
      return
    }
    close()
    apply(value)
    setChosen(label)
  }
  function commit() {
    const remaining = presets.filter((p) => p.name.toLowerCase() !== name.toLowerCase())
    if (mode === 'save') {
      if (!settings || !name) return
      remaining.unshift({ name, settings })
    }
    if (!update({ ...library, presets: remaining })) {
      setWarning('无法保存导出方案，请检查本机存储空间')
      return
    }
    setChosen(mode === 'save' ? name : '')
    close()
  }
  function edit(action: 'save' | 'remove', label = '') {
    setDraft(label || presets.find((entry) => entry.name === chosen)?.name || '')
    setWarning('')
    setUnusable('')
    setMode(action)
  }

  return (
    <fieldset
      className="ex-presets"
      disabled={blocked}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && (mode !== 'pick' || warning) && !event.nativeEvent.isComposing) {
          event.preventDefault()
          close()
        }
      }}
    >
      <div className="ex-plan">
        {mode === 'pick' ? (
          <>
            <label htmlFor="ex-plan">{tr('导出方案')}</label>
            <select
              id="ex-plan"
              value={selected?.name ?? ''}
              onChange={(e) => {
                const item = choices.find((p) => p.name === e.target.value)
                if (item) choose(item.settings, item.name)
              }}
            >
              <option value="" disabled>
                {tr('自定设置')}
              </option>
              {presets.length > 0 && (
                <optgroup label={tr('我的方案')}>
                  {presets.map((p) => (
                    <option key={p.name} value={p.name}>
                      {p.name}
                    </option>
                  ))}
                </optgroup>
              )}
              <optgroup label={tr('常用方案')}>
                {defaults.map((p) => (
                  <option key={p.name} value={p.name}>
                    {tr(p.name)}
                  </option>
                ))}
              </optgroup>
            </select>
            {last && (
              <button
                type="button"
                onClick={() => choose(last)}
                title={tr('沿用上次成功导出的参数，导出位置需另选')}
              >
                <RotateCcw size={14} />
                {tr('沿用上次')}
              </button>
            )}
            <button type="button" onClick={() => edit('save')} disabled={!settings}>
              <BookmarkPlus size={15} />
              {tr('保存方案')}
            </button>
            {selected && presets.includes(selected) && (
              <button
                type="button"
                onClick={() => edit('remove', selected.name)}
                aria-label={tr('删除导出方案')}
                title={tr('删除此方案')}
              >
                <Trash2 size={15} />
              </button>
            )}
          </>
        ) : (
          <>
            {mode === 'save' ? (
              <>
                <label htmlFor="ex-plan-name">{tr('方案名称')}</label>
                <input
                  autoFocus
                  id="ex-plan-name"
                  maxLength={32}
                  value={draft}
                  onFocus={(e) => e.target.select()}
                  placeholder={tr('例如 婚礼交付')}
                  onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.nativeEvent.isComposing && !replace) {
                      e.preventDefault()
                      commit()
                    }
                  }}
                />
              </>
            ) : (
              <span>{tr('删除方案「')}{draft}」？</span>
            )}
            <button type="button" onClick={close}>
              {tr('返回')}
            </button>
            <button
              type="button"
              disabled={mode === 'save' && (!name || !settings)}
              onClick={commit}
              className="ex-plan-confirm"
            >
              {mode === 'remove' ? tr('确认删除') : replace ? tr('替换同名方案') : tr('确认保存')}
            </button>
          </>
        )}
      </div>
      {(warning || (mode === 'save' && !!draft && !name)) && (
        <small role="alert">
          {tr(warning) || tr('请填写有效名称，避开文件路径符号和内置方案名称')}
          {unusable && (
            <button type="button" onClick={() => edit('remove', unusable)}>
              {tr('删除「')}{unusable}」
            </button>
          )}
        </small>
      )}
    </fieldset>
  )
}
