import { tr } from '../../i18n/index'
import { toolLabel } from '../editor/toolLabels'
import { useMemo, useState } from 'react'
import { Scan, Link2, Plus, X, Eye, EyeOff, RotateCcw, FlipHorizontal2, WandSparkles } from 'lucide-react'
import { Fold, Slider } from '../editor/Adjust'
import { ModelNeeded, useModels } from '../models/ModelCenter'
import { separate } from '../../engine/masks/prepare'
import { garmentMask } from '../../engine/garment/settings'
import {
  defaultRegion,
  targets,
  adjustments,
  targetName,
  effectiveTargets,
  trimRetouch,
  hairKeys,
  bodyKeys,
  localRetouchKeys,
  localRetouchLabels,
  naturalRegions,
  quickRegion,
  hasRetouchArea,
  startPartialRegion,
  type LocalRetouchKey,
  type NaturalRegion,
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
  const map = edit.semantic?.map ?? garmentMask(base.garment)
  const haveModel = state.segment?.state === 'ready'
  const activeBits = current ? effectiveTargets(current) : 0
  // Keep linked controls mounted through zero so releasing the pointer commits the edit.
  const hair = activeBits === 2 || (!!(activeBits & 2) && hairKeys.some((key) => current[key] !== undefined))
  const skin = activeBits === 4 || (!!(activeBits & 4) && bodyKeys.some((key) => current[key] !== undefined))
  const empty = useMemo(
    () => map && current && !hasRetouchArea(map, current),
    [map, current?.custom, current?.bits, current?.invert],
  )
  function focus(i: number) {
    setBrush(null)
    choose(i)
    onOverlay({ layer: i })
  }
  function change(next: RegionLayer[], title?: string) {
    onChange(
      {
        ...base,
        semantic: next.length && map ? { map, layers: next } : undefined,
      },
      title,
    )
  }
  function adjust(patch: Partial<RegionLayer>, title?: string) {
    change(
      layers.map((l, i) =>
        i === index ? (patch.bits ? trimRetouch({ ...l, ...patch }) : { ...l, ...patch }) : l,
      ),
      title,
    )
  }
  function create() {
    if (map) {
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
  function previewResult() {
    if (props.brush) setBrush(null)
    if (props.overlay) onOverlay(false)
  }
  function quick(style: NaturalRegion) {
    const next = quickRegion(layers, index, style)
    if (!next) return
    const title = '智能选区 · ' + style.name
    previewResult()
    link(false)
    choose(next.index)
    if (map) {
      change(next.layers, title)
      return
    }
    void generate(title, async (report) => {
      report(tr('正在识别{0}', toolLabel(targetName(style.bits))))
      const map = await separate(original, gpu)
      return { ...base, semantic: { map, layers: next.layers } }
    })
  }
  function reset() {
    const cleared = { ...current, ...adjustments }
    for (const key of localRetouchKeys) delete cleared[key]
    change(
      layers.map((l, i) => (i === index ? cleared : l)),
      '重置选区参数',
    )
  }
  function partial() {
    if (!map || !current || current.custom) return
    adjust(startPartialRegion(map, current), '从空白涂抹' + targetName(activeBits))
    setBrush({ layer: index, mode: 'add' })
    onOverlay({ layer: index })
  }
  function retouch(key: LocalRetouchKey) {
    const label = localRetouchLabels[key]
    function update(value: number, commit = false) {
      previewResult()
      adjust({ [key]: value }, commit ? '智能选区 · ' + label : undefined)
    }
    return (
      <Slider
        key={key}
        name={label}
        value={current[key] ?? 0}
        onDrag={(v) => update(v)}
        onCommit={(v) => update(v, true)}
      />
    )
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
              title={tr('新建蒙版')}
              aria-label={tr('新建蒙版')}
              className="reset"
              disabled={layers.length >= 8}
              onClick={create}
            >
              <Plus size={15} />
            </button>
          )
        }
      >
        {(map || haveModel) && (
          <div className="mask-quick">
            {naturalRegions.map((style) => {
              const full = layers.length >= 8 && !quickRegion(layers, index, style)
              return (
                <button
                  key={style.bits}
                  className="mask-scan"
                  disabled={full}
                  title={
                    full
                      ? tr('已达 8 个蒙版，请先删除一个')
                      : style.bits === 2
                        ? tr('增强发丝质感与头发光泽')
                        : tr('匀肤、磨皮和提亮身体皮肤，包含裸露的手臂和手部')
                  }
                  onClick={() => quick(style)}
                >
                  <WandSparkles size={13} />
                  {tr(style.name)}
                </button>
              )
            })}
          </div>
        )}
        {!current ? (
          map || haveModel ? (
            <button className="mask-scan" onClick={create}>
              <Scan size={15} />
              {tr('识别人物与背景')}
            </button>
          ) : (
            <>
              <ModelNeeded open={open} ids={['segment']} title="安装智能选区" />
              <small className="mask-caption">
                {tr('识别头发和身体皮肤后，可一键亮发或柔肤，包含裸露的手臂与手部。')}
              </small>
            </>
          )
        ) : (
          <>
            <div className="mask-list">
              {layers.map((l, i) => (
                <div key={i} className={index === i ? 'current' : ''}>
                  <button
                    title={l.enabled ? tr('隐藏') : tr('启用')}
                    aria-label={tr('切换蒙版 {0}', (i + 1))}
                    onClick={() =>
                      change(
                        layers.map((v, j) => (i === j ? { ...v, enabled: !v.enabled } : v)),
                        '切换智能蒙版',
                      )
                    }
                  >
                    {l.enabled ? <Eye size={14} /> : <EyeOff size={14} />}
                  </button>
                  <button title={toolLabel(targetName(l.bits))} onClick={() => focus(i)}>
                    <small>{String(i + 1).padStart(2, '0')}</small>
                    <span>
                      {toolLabel(targetName(l.bits))}
                      {l.invert ? tr(' · 反选') : ''}
                      {l.custom ? tr(' · 笔刷') : ''}
                    </span>
                  </button>
                  <button
                    title={tr('删除蒙版')}
                    aria-label={tr('删除蒙版 {0}', (i + 1))}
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
                {tr('联动选择')}
              </button>
              <button
                aria-pressed={current.invert}
                onClick={() => adjust({ invert: !current.invert }, '智能选区反选')}
              >
                <FlipHorizontal2 size={14} />
                {tr('反选')}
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
                    {tr(label)}
                  </button>
                )
              })}
            </div>
            <MaskTools layer={index} controls={props} />
            {current.custom ? (
              <button className="mask-clear" onClick={() => adjust({ custom: undefined }, '清除选区笔刷')}>
                {tr('清除笔刷修正')}
              </button>
            ) : (
              (activeBits === 2 || activeBits === 4) && (
                <button className="mask-clear" title={tr('从空白选区开始，只调整画笔涂到的位置')} onClick={partial}>
                  {tr('只涂局部')}
                </button>
              )
            )}
            <div className="mask-values">
              <div>
                <span>{tr('选区调整')}</span>
                <button aria-label={tr('重置选区参数')} title={tr('重置选区参数')} onClick={reset}>
                  <RotateCcw size={13} />
                </button>
              </div>
              {empty && (
                <small className="mask-caption mask-empty" role="status">
                  {current.custom
                    ? tr('选区为空，请用「添加」刷过要调整的部位。')
                    : tr('未识别到清晰的{0}，可用「添加」补画选区。', toolLabel(targetName(activeBits)))}
                </small>
              )}
              {hair && hairKeys.map(retouch)}
              {skin && bodyKeys.map(retouch)}
              {skin && (
                <small className="mask-caption">
                  {tr('身体皮肤包含裸露的手臂、手部。')}
                  {!current.custom && activeBits === 4
                    ? tr('只修手部可点「只涂局部」，再刷过手部。')
                    : tr('用「擦除」排除其他区域。')}
                </small>
              )}
              {setting('exposure', '选区曝光', -5, 5, 0.01)}
              {setting('temp', '选区色温')}
              {setting('tint', '选区色调')}
              {setting('contrast', '选区对比度')}
              {setting('saturation', '选区饱和度')}
              {setting('feather', '选区羽化', 0)}
              {setting('opacity', '不透明度', 0)}
            </div>
            <small className="mask-caption">{tr('可叠加 8 个蒙版。改选区域会清空该蒙版的笔刷修正。')}</small>
          </>
        )}
      </Fold>
    </section>
  )
}
