import { useState } from 'react'
import {
  Brush,
  Columns2,
  RotateCw,
  ChevronDown,
  ChevronRight,
  Eraser,
  Eye,
  EyeOff,
  RotateCcw,
  ShieldCheck,
  Trash2,
} from 'lucide-react'
import { guardDefaults, type GuardEdit } from '../../engine/guard'
import { matteFor } from '../../engine/masks/prepare'
import type { MatteQuality } from '../../engine/masks/background'
import { preferred } from '../../platform/models'
import { useModels } from '../models/ModelCenter'
import { MaskTools, type MaskProps } from '../masks/MaskTools'
import { Slider } from '../editor/Adjust'
import './guard.css'

export default function GuardPanel(
  props: MaskProps & { compare: boolean; onCompare: (active: boolean) => void },
) {
  const { base, edit, open, onChange, original, gpu, generate, overlay, onOverlay, brush, setBrush } = props
  const settings = edit.guard
  const { state } = useModels()
  const [expanded, setExpanded] = useState(false)
  const precise = state.matte?.state === 'ready' || base.background?.quality === 'matte'
  const quick = !!base.semantic || state.segment?.state === 'ready' || base.background?.quality === 'semantic'
  const best = preferred('cutout')
  const quality = quick && (!precise || best.selected.id === 'semantic') ? 'semantic' : 'matte'
  const shown = typeof overlay === 'object' && overlay.layer === 'freeze'
  function endBrush() {
    if (brush?.layer === 'guard' || brush?.layer === 'freeze') setBrush(null)
    if (typeof overlay === 'object' && (overlay.layer === 'guard' || overlay.layer === 'freeze'))
      onOverlay(false)
  }
  function create(quality: MatteQuality) {
    if (quality === 'matte' ? !precise : !quick) {
      open([quality === 'matte' ? 'matte' : 'segment'])
      return
    }
    endBrush()
    setExpanded(true)
    void generate('液化背景修复', async (report) => {
      report('分离人物和背景')
      const matte =
        base.background?.quality === quality
          ? base.background.matte
          : await matteFor(original, gpu, quality, base.semantic?.map)
      return { ...base, guard: { ...(base.guard ?? guardDefaults), matte, enabled: true, quality } }
    })
  }
  function update(changes: Partial<GuardEdit>, title?: string) {
    if (settings) onChange({ ...base, guard: { ...settings, ...changes } }, title)
  }
  function slider(field: 'strength' | 'range', name: string, min: number) {
    return (
      <Slider
        name={name}
        min={min}
        max={100}
        value={settings?.[field] ?? guardDefaults[field]}
        reset={guardDefaults[field]}
        onDrag={(n) => update({ [field]: n })}
        onCommit={(n) => update({ [field]: n }, name)}
      />
    )
  }
  return (
    <section className="guard-panel fold" aria-label="液化背景修复">
      <div className="fold-header">
        <button
          aria-expanded={expanded}
          onClick={() => {
            if (expanded) endBrush()
            setExpanded(!expanded)
          }}
        >
          {expanded ? <ChevronDown size={15} /> : <ChevronRight size={15} />}液化背景修复
        </button>
        {!settings ? (
          <button
            className="guard-start"
            title={precise || quick ? '按模型中心的首选方案分离人物与背景' : '安装人物分割模型'}
            onClick={() => (precise || quick ? create(quality) : open(best.selected.requires))}
          >
            <ShieldCheck size={13} />
            {precise || quick ? '生成' : '安装模型'}
          </button>
        ) : (
          <div className="guard-header">
            <label>
              <input
                type="checkbox"
                aria-label="启用背景保护"
                checked={settings.enabled}
                onChange={(e) => {
                  endBrush()
                  update({ enabled: e.target.checked }, e.target.checked ? '启用背景保护' : '暂停背景保护')
                }}
              />
              {settings.enabled ? '已启用' : '已暂停'}
            </label>
            <button
              title="移除背景保护"
              aria-label="移除背景保护"
              onClick={() => {
                endBrush()
                setExpanded(false)
                onChange({ ...base, guard: undefined }, '移除背景保护')
              }}
            >
              <RotateCcw size={14} />
            </button>
          </div>
        )}
      </div>
      {expanded && (
        <div className="fold-body">
          <div className="effect-ab">
            <button onClick={() => (precise || quick ? create(quality) : open(best.selected.requires))}>
              <RotateCw size={13} />
              {settings ? '重新分离人物' : '智能分离人物'}
            </button>
            {settings?.enabled && (
              <button
                aria-label="对比背景保护"
                aria-pressed={props.compare}
                onClick={() => {
                  endBrush()
                  props.onCompare(!props.compare)
                }}
              >
                <Columns2 size={13} />
                {props.compare ? '退出对比' : '对比未保护'}
              </button>
            )}
          </div>
          {settings ? (
            <fieldset disabled={!settings.enabled}>
              {slider('strength', '保护力度', 0)}
              {slider('range', '修复范围', -100)}
              <label>
                <input
                  type="checkbox"
                  checked={settings.manual}
                  onChange={(e) => update({ manual: e.target.checked }, '手动液化背景保护')}
                />
                应用于手动液化
              </label>
              <div className="guard-label">
                <i />
                人物选区
              </div>
              <MaskTools controls={props} layer="guard" />
              <div className="guard-label freeze">
                <i />
                冻结区域
                <button
                  title="清除冻结区域"
                  aria-label="清除冻结区域"
                  disabled={!settings.freeze}
                  onClick={() => {
                    endBrush()
                    update({ freeze: undefined }, '清除冻结区域')
                  }}
                >
                  <Trash2 size={13} />
                </button>
              </div>
              <div className="mask-tools">
                <button aria-pressed={shown} onClick={() => onOverlay(shown ? false : { layer: 'freeze' })}>
                  {shown ? <EyeOff size={14} /> : <Eye size={14} />}显示冻结区
                </button>
                {(['add', 'remove'] as const).map((mode) => {
                  const selected = brush?.layer === 'freeze' && brush.mode === mode
                  return (
                    <button
                      key={mode}
                      aria-pressed={selected}
                      onClick={() => {
                        setBrush(selected ? null : { layer: 'freeze', mode })
                        if (!selected) onOverlay({ layer: 'freeze' })
                      }}
                    >
                      {mode === 'add' ? <Brush size={14} /> : <Eraser size={14} />}
                      {mode === 'add' ? '冻结' : '解冻'}
                    </button>
                  )
                })}
              </div>
              <small className="mask-caption">
                蓝色人物跟随美型，红色冻结区固定不动。显示选区时暂时还原形变，隐藏后查看修复效果。
              </small>
            </fieldset>
          ) : (
            <small className="mask-caption">
              先分离人物与背景，瘦脸瘦身时保持墙线和门框的位置。可用笔刷修正人物轮廓或单独冻结局部。
            </small>
          )}
        </div>
      )}
    </section>
  )
}
