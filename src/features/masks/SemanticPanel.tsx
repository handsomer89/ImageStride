import { useState } from 'react'
import { Scan, Link2, Plus, X, Eye, EyeOff, RotateCcw, FlipHorizontal2 } from 'lucide-react'
import { Fold, Slider } from '../editor/Adjust'
import { ModelNeeded, useModels } from '../models/ModelCenter'
import { separate } from '../../engine/masks/prepare'
import {
  defaultRegion,
  targets,
  adjustments,
  targetName,
  type RegionTones,
  type RegionLayer,
} from '../../engine/masks/semantic'
import { MaskTools, type MaskProps } from './MaskTools'

export default function SemanticPanel(props: MaskProps) {
  const { edit, base, open, generate, original, gpu, onChange, onOverlay, setBrush } = props
  const { state } = useModels()
  const layers = edit.semantic?.layers ?? []
  const [selected, choose] = useState(0)
  const [linked, link] = useState(false)
  const index = Math.max(0, Math.min(selected, layers.length - 1))
  const current = layers[index]
  const haveModel = state.segment?.state === 'ready'
  function focus(i: number) {
    setBrush(null)
    choose(i)
    onOverlay({ layer: i })
  }
  function change(next: RegionLayer[], title?: string) {
    onChange(
      {
        ...base,
        semantic: next.length && edit.semantic ? { map: edit.semantic.map, layers: next } : undefined,
      },
      title,
    )
  }
  function adjust(patch: Partial<RegionLayer>, title?: string) {
    change(
      layers.map((l, i) => (i === index ? { ...l, ...patch } : l)),
      title,
    )
  }
  function create() {
    const existing = base.semantic
    if (existing) {
      change([...layers, { ...defaultRegion }], '添加智能蒙版')
      focus(layers.length)
      return
    }
    void generate('识别人物与背景', async (report) => {
      report('正在分离头发、皮肤、衣物与背景')
      const map = await separate(original, gpu)
      focus(0)
      return { ...base, semantic: { map, layers: [{ ...defaultRegion }] } }
    })
  }
  function setting(k: keyof RegionTones, name: string, min = -100, max = 100, step = 1) {
    return (
      <Slider
        key={k}
        name={name}
        min={min}
        max={max}
        step={step}
        value={current[k]}
        reset={adjustments[k]}
        onDrag={(v) => adjust({ [k]: v })}
        onCommit={(v) => adjust({ [k]: v }, '智能选区 · ' + name)}
      />
    )
  }
  return (
    <section className="ai-regions">
      <Fold
        title="智能选区"
        actions={
          current && (
            <button
              title="新建蒙版"
              aria-label="新建蒙版"
              className="reset"
              disabled={layers.length >= 8}
              onClick={create}
            >
              <Plus size={15} />
            </button>
          )
        }
      >
        {!current ? (
          haveModel ? (
            <button className="mask-scan" onClick={create}>
              <Scan size={15} />
              识别人物与背景
            </button>
          ) : (
            <ModelNeeded open={open} ids={['segment']} title="安装智能选区" />
          )
        ) : (
          <>
            <div className="mask-list">
              {layers.map((l, i) => (
                <div key={i} className={index === i ? 'current' : ''}>
                  <button
                    title={l.enabled ? '隐藏' : '启用'}
                    aria-label={'切换蒙版 ' + (i + 1)}
                    onClick={() =>
                      change(
                        layers.map((v, j) => (i === j ? { ...v, enabled: !v.enabled } : v)),
                        '切换智能蒙版',
                      )
                    }
                  >
                    {l.enabled ? <Eye size={14} /> : <EyeOff size={14} />}
                  </button>
                  <button title={targetName(l.bits)} onClick={() => focus(i)}>
                    <small>{String(i + 1).padStart(2, '0')}</small>
                    <span>
                      {targetName(l.bits)}
                      {l.invert ? ' · 反选' : ''}
                      {l.custom ? ' · 笔刷' : ''}
                    </span>
                  </button>
                  <button
                    title="删除蒙版"
                    aria-label={'删除蒙版 ' + (i + 1)}
                    onClick={() => {
                      setBrush(null)
                      onOverlay(false)
                      change(
                        layers.filter((_, j) => i !== j),
                        '删除智能蒙版',
                      )
                      choose(Math.max(0, i - 1))
                    }}
                  >
                    <X size={13} />
                  </button>
                </div>
              ))}
            </div>
            <div className="mask-tools">
              <button aria-pressed={linked} onClick={() => link(!linked)}>
                <Link2 size={14} />
                联动选择
              </button>
              <button
                aria-pressed={current.invert}
                onClick={() => adjust({ invert: !current.invert }, '智能选区反选')}
              >
                <FlipHorizontal2 size={14} />
                反选
              </button>
            </div>
            <div className="mask-targets">
              {targets.map(([label, bits]) => {
                const active = linked ? (current.bits & bits) === bits : current.bits === bits
                return (
                  <button
                    key={bits}
                    aria-pressed={active}
                    onClick={() => {
                      const next = linked ? (active ? current.bits & ~bits : current.bits | bits) : bits
                      if (!next || next === current.bits) return
                      focus(index)
                      adjust({ bits: next, custom: undefined }, '选择' + label)
                    }}
                  >
                    {label}
                  </button>
                )
              })}
            </div>
            <MaskTools layer={index} controls={props} />
            {current.custom && (
              <button className="mask-clear" onClick={() => adjust({ custom: undefined }, '清除选区笔刷')}>
                清除笔刷修正
              </button>
            )}
            <div className="mask-values">
              <div>
                <span>选区调整</span>
                <button
                  aria-label="重置选区参数"
                  title="重置选区参数"
                  onClick={() => adjust(adjustments, '重置选区参数')}
                >
                  <RotateCcw size={13} />
                </button>
              </div>
              {setting('exposure', '选区曝光', -5, 5, 0.01)}
              {setting('temp', '选区色温')}
              {setting('tint', '选区色调')}
              {setting('contrast', '选区对比度')}
              {setting('saturation', '选区饱和度')}
              {setting('feather', '选区羽化', 0)}
              {setting('opacity', '不透明度', 0)}
            </div>
            <small className="mask-caption">可叠加 8 个蒙版。改选区域会清空该蒙版的笔刷修正。</small>
          </>
        )}
      </Fold>
    </section>
  )
}
