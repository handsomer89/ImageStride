import { tr } from '../../i18n/index'
import { useState } from 'react'
import { Eye, EyeOff, RotateCcw, FileDown } from 'lucide-react'
import { labels } from '../../core/model'
import {
  defaultFinish,
  groupActive,
  postKeys,
  validFinish,
  type FinishGroup,
  type FinishSettings,
} from '../../engine/finishing/settings.ts'
import { Fold, grad, range } from '../editor/Adjust'
import { Calibration, Selective } from './Colour'
import CubeExport from './CubeExport'
import { Control, Reset, type Block } from './Controls'
import Grading from './Grading'
import Levels from './Levels'
import { useGroupPreview } from './useGroupPreview'
import './finishing.css'

type Props = {
  value?: FinishSettings
  onPreview?: (value: FinishSettings | null) => void
  onChange: (v: FinishSettings | undefined, title?: string) => void
  image: HTMLCanvasElement
}

const defaults = defaultFinish()
const sections: Record<FinishGroup, string> = {
  post: '光线和颜色',
  levels: '色阶',
  grade: '颜色分级',
  selective: '可选颜色',
  calibration: '校准',
}
export default function FinishPanel({ value, onChange, onPreview, image }: Props) {
  const { current, control } = useGroupPreview(validFinish(value) ? value : defaults, onPreview)
  const [exporting, expand] = useState(false)
  function update(next: FinishSettings, title?: string) {
    onChange({ ...next, enabled: true }, title)
  }
  function bind<K extends FinishGroup>(key: K): Block<FinishSettings[K]> {
    return { value: current[key], onChange: (v, title) => update({ ...current, [key]: v }, title) }
  }
  function actions(key: FinishGroup) {
    const title = sections[key]
    return (
      <>
        {control(key, title)}
        <Reset
          title={title}
          active={groupActive[key](current)}
          onClick={() => bind(key).onChange(defaults[key], '重置' + title)}
        />
      </>
    )
  }
  return (
    <div className="fin-panel">
      <div className="panel-title">
        <span>{tr('后调色')}</span>
        <button
          type="button"
          className="fin-open-export"
          aria-expanded={exporting}
          onClick={() => expand(!exporting)}
          title={tr('将本面板效果另存为 3D LUT')}
        >
          <FileDown size={14} />
          {tr('导出 LUT')}
        </button>
        <button
          type="button"
          className="fin-bypass"
          aria-pressed={current.enabled}
          aria-label={tr('启用后调色')}
          title={current.enabled ? tr('暂时关闭本面板效果') : tr('恢复本面板效果')}
          disabled={!value}
          onClick={() =>
            onChange({ ...current, enabled: !current.enabled }, current.enabled ? '暂停后调色' : '恢复后调色')
          }
        >
          {current.enabled ? <Eye size={16} /> : <EyeOff size={16} />}
        </button>
        <button
          type="button"
          aria-label={tr('重置后调色')}
          title={tr('重置本面板全部参数')}
          disabled={!value}
          onClick={() => onChange(undefined, '重置后调色')}
        >
          <RotateCcw size={14} />
        </button>
      </div>
      {exporting && <CubeExport value={current} />}
      <div className="fin-intro">
        <Control
          name="总强度"
          full="后调色总强度"
          min={0}
          reset={100}
          value={current.strength}
          step={0.01}
          update={(n, title) => update({ ...current, strength: n }, title)}
        />
        {!current.enabled && <p className="fin-note">{tr('已暂停。再次调整参数会恢复本面板的效果。')}</p>}
      </div>
      <Fold title={sections.post} actions={actions('post')}>
        {postKeys.map((key) => (
          <Control
            name={labels[key]}
            full={'后调色' + labels[key]}
            accessibleName={tr('后调色{0}', tr(labels[key]))}
            key={key}
            value={current.post[key]}
            {...range(key)}
            bg={grad[key]}
            update={(n, title) => bind('post').onChange({ ...current.post, [key]: n }, title)}
          />
        ))}
      </Fold>
      <Fold title="色阶" actions={actions('levels')}>
        <Levels image={image} {...bind('levels')} />
      </Fold>
      <Fold title="颜色分级" actions={actions('grade')} closed={!groupActive.grade(current)}>
        <Grading {...bind('grade')} />
      </Fold>
      <Fold title="可选颜色" actions={actions('selective')} closed={!groupActive.selective(current)}>
        <Selective {...bind('selective')} />
      </Fold>
      <Fold title="校准" actions={actions('calibration')} closed={!groupActive.calibration(current)}>
        <Calibration {...bind('calibration')} />
      </Fold>
    </div>
  )
}
