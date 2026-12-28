import { labelList, presetTitle } from './display'
import { locale, tr } from '../../i18n/index'
import { Fragment, useState } from 'react'
import { ListChecks, ChevronRight, CopyPlus } from 'lucide-react'
import { presetIncludes, selectPresetParts } from '../../core/presets/capture'
import { presetRegionLimit, regionRoom } from '../../core/presets/sections'
import type { Preset } from '../../core/model'
import type { OpenModels } from '../models/ModelCenter'
import { desktop } from '../../platform/desktop'
import { installed } from '../../platform/models'
import { Dialog } from './LibraryDialogs'
import { RequiredModels, modelRequirements } from './RequiredModels'
import { compactSummary, recipeDetails } from './effectContents'
import { RegionChecks } from './ChoiceGroup'
import { forDetailApply, regionChoices, selectRegions, type LookApplication } from './choiceGroups'
import './contents.css'

export function RecipeSummary({ preset, open }: { preset: Preset; open: () => void }) {
  const sections = presetIncludes(preset)
  if (!sections.length) return null
  return (
    <button
      className="lb-contents"
      aria-label={tr('查看预设效果')}
      title={tr('查看或选择效果 · {0}', labelList(sections))}
      onClick={open}
    >
      <ListChecks size={14} />
      <span>{compactSummary(sections)}</span>
      <b>{tr('明细')}</b>
      <ChevronRight size={13} />
    </button>
  )
}

type Props = {
  preset: Preset
  existingLayers: number
  count: number
  close: () => void
  apply: (preset: LookApplication, batch: boolean) => void
  save: (preset: Preset) => void
  models?: OpenModels
}

export function PresetContents({
  preset,
  existingLayers,
  count,
  close,
  apply,
  save,
  models,
}: Props) {
  const rows = recipeDetails(preset)
  const labels = rows.map((r) => r.label)
  const [checked, select] = useState(labels)
  const regions = regionChoices(preset.semantic)
  const allRegions = regions.map((region) => region.index)
  const [selected, setSelected] = useState(allRegions)
  const all = checked.length === rows.length && selected.length === regions.length
  const subset = all ? preset : selectPresetParts(preset, checked)
  const current = !all && subset.semantic ? { ...subset, semantic: selectRegions(regions, selected) } : subset
  const application = forDetailApply(current, regions.length)
  const batch = count > 1
  const room = regionRoom(existingLayers)
  const full = !!application.append && !room
  const empty = !checked.length
  const cannotApplyCurrent = empty || !count || (full && checked.length === 1)
  function check(label: string, on: boolean) {
    select((previous) => labels.filter((item) => (item === label ? on : previous.includes(item))))
  }
  const modelLink: OpenModels | undefined = models
    ? (ids, feature) => {
        close()
        models(ids, feature)
      }
    : undefined
  return (
    <Dialog title="预设效果" close={close}>
      <div className="lb-contents-dialog">
        <div className="lb-contents-header">
          <strong>{presetTitle(preset)}</strong>
          <small>
            {tr('已选 {0} / {1} 组', checked.length, rows.length)}
          </small>
          <button
            onClick={() => {
              select(all ? [] : labels)
              setSelected(all ? [] : allRegions)
            }}
          >
            {all ? tr('清空') : tr('全选')}
          </button>
        </div>
        <p>{tr('以下数值已计入预设强度。只应用勾选的效果，未选的组保持不变。')}</p>
        <div className="lb-contents-list" role="group" aria-label={tr('选择应用的效果')}>
          {rows.map(({ label, part, contents }) => {
            const missing = desktop && modelRequirements(part).some((id) => !installed(id))
            const layered = !!part.semantic && regions.length > 1
            const partial = layered && selected.length > 0 && selected.length < regions.length
            return (
              <Fragment key={label}>
                <label>
                  <input
                    aria-label={tr(label)}
                    type="checkbox"
                    checked={checked.includes(label) && !partial}
                    ref={(node) => {
                      if (node) node.indeterminate = partial
                    }}
                    onChange={(e) => {
                      check(label, e.target.checked)
                      if (part.semantic) setSelected(e.target.checked ? allRegions : [])
                    }}
                  />
                  <span>
                    <b>{tr(label)}</b>
                    {missing && <small>{tr('模型未就绪')}</small>}
                  </span>
                  <span>
                    {layered
                      ? tr('已选 {0} / {1} 层', selected.length, regions.length)
                      : contents.join(' · ') || tr('还原本组')}
                  </span>
                </label>
                {layered && (
                  <RegionChecks
                    choices={regions}
                    selected={selected}
                    change={(ids) => {
                      setSelected(ids)
                      check(label, !!ids.length)
                    }}
                  />
                )}
              </Fragment>
            )
          })}
        </div>
        {!empty && <RequiredModels preset={current} open={modelLink} />}
        {current.semantic?.length ? (
          <p className="lb-region-policy" role="status">
            {application.append ? (
              <>
                <strong>{tr('叠加所选 {0} 层', current.semantic.length)}</strong>
                {tr('，保留原有选区和手绘修正。 每张最多 {0} 层，按预设顺序加入，超出部分跳过。', presetRegionLimit)}
                {locale() === 'en-US' && ' '}
                {full
                  ? tr('当前照片已满，无法新增选区。')
                  : !!existingLayers && tr('当前还可新增 {0} 层。', room)}
              </>
            ) : (
              <>
                <strong>{tr('整组替换智能选区')}</strong>{tr('。单张应用会替换原选区及其手绘修正。')}
                {batch && locale() === 'en-US' && ' '}
                {batch && tr('批量应用保留手调过的整组选区，只替换其他照片的选区。')}
              </>
            )}
          </p>
        ) : (
          batch && <p>{tr('批量应用时，保留每张照片的手动调整。')}</p>
        )}
      </div>
      <footer className="lb-contents-go">
        <button disabled={empty} onClick={() => save(current)}>
          <CopyPlus size={14} />
          {tr('另存预设')}
        </button>
        {batch && (
          <button disabled={cannotApplyCurrent} onClick={() => apply(application, false)}>
            {tr('仅应用当前')}
          </button>
        )}
        <button
          disabled={batch ? empty : cannotApplyCurrent}
          className="primary"
          onClick={() => apply(application, batch)}
        >
          {batch ? tr('应用到 {0} 张', count) : tr('应用勾选效果')}
        </button>
      </footer>
    </Dialog>
  )
}
