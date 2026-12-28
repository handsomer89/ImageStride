import { tr } from '../../i18n/index'
import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Images, Pause, Play, RefreshCcw, X } from 'lucide-react'
import type { Edit, Photo } from '../../core/model'
import { defaults, propose } from '../../engine/harmonize'
import { planBatch, settingsFor } from '../../engine/harmonize/batch'
import Controls from './Controls'
import { Film, Review } from './Review'
import { useFrames, useResult } from './frames'
import './harmonize.css'

export type HarmonizeProps = {
  current: Photo
  photos: Photo[]
  selected: string[]
  onClose: () => void
  onApply: (items: { id: string; edit: Edit }[]) => void
}

const empty = new Set<string>()
const shared = new Map<string, number>()
export default function HarmonizeDialog({ current, photos, selected, onApply, onClose }: HarmonizeProps) {
  const dialog = useRef<HTMLDialogElement>(null)
  const committed = useRef(false)
  const [scope] = useState(() => {
    const ids = new Set(selected)
    ids.add(current.id)
    const all = Array.from(new Map([...photos, current].map((p) => [p.id, p])).values())
    const chosen = all.filter((p) => ids.has(p.id))
    return { all, chosen }
  })
  const [project, allPhotos] = useState(scope.chosen.length < 2)
  const pool = project ? scope.all : scope.chosen
  const [source, reference] = useState(current)
  const [focus, show] = useState<Photo>()
  const targets = useMemo(() => pool.filter((p) => p.id !== source.id), [pool, source.id])
  const index = pool.indexOf(source)
  const neighbor = pool[index + 1] ?? pool[index - 1]
  const active = focus && targets.includes(focus) ? focus : neighbor
  const position = active ? targets.indexOf(active) : -1
  // Opening the tool with a single selection is not an instruction to
  // process the entire project. Start with just the adjacent target.
  const [excluded, omit] = useState(() =>
    scope.chosen.length > 1 ? empty : new Set(targets.filter((p) => p.id !== neighbor?.id).map((p) => p.id)),
  )
  const [options, change] = useState(defaults)
  const [overrides, override] = useState(shared)
  const individual = active ? overrides.get(active.id) : undefined
  const [peek, hold] = useState(false)
  const [scan, run] = useState(pool.length <= 36)
  const { ref, active: visible, readings, retry } = useFrames(pool, source, active, scan, excluded)
  const batch = useMemo(
    () => planBatch(pool, source.id, readings, excluded, options, overrides),
    [pool, source.id, readings, excluded, options, overrides],
  )
  // A new reading for an unrelated photo must not repaint the active pair.
  const currentPlan = useMemo(
    () =>
      active && visible && ref
        ? propose(active.edit, visible.meter, ref.meter, settingsFor(options, individual))
        : undefined,
    [active, visible, ref, options, individual],
  )
  const after = useResult(visible, currentPlan?.edit)
  const included = !!active && !excluded.has(active.id)
  const original = readings.get(source.id)
  const broken = original && 'error' in original
  const failed = broken || batch.skipped > 0 || !!after?.error
  const ready =
    batch.ready && !!ref && (!included || !currentPlan?.fields.length || (!!after?.image && !after.pending))
  const working = batch.pending > 0 && !broken
  const total = batch.included + 1
  const done = total - batch.pending - (original ? 0 : 1)
  useEffect(() => {
    const node = dialog.current!
    node.showModal()
    const clear = () => hold(false)
    window.addEventListener('blur', clear)
    return () => {
      window.removeEventListener('blur', clear)
      node.close()
    }
  }, [])
  function changeScope(all: boolean) {
    if (all === project) return
    allPhotos(all)
    reference(current)
    show(undefined)
    omit(empty)
    run((all ? scope.all : scope.chosen).length <= 36)
    hold(false)
  }
  function toggle(id: string) {
    const next = new Set(excluded)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    omit(next)
  }
  function choose() {
    if (!active) return
    reference(active)
    show(source)
    const next = new Set(excluded)
    next.delete(active.id)
    omit(next)
    hold(false)
  }
  function navigate(delta: number) {
    const next = targets[position + delta]
    if (next) show(next)
  }
  function checkNext() {
    const i = batch.review.indexOf(active.id)
    const id = batch.review[(i + 1) % batch.review.length]
    const candidate = targets.find((p) => p.id === id)
    if (candidate) show(candidate)
  }
  function apply() {
    if (!ready || committed.current) return
    committed.current = true
    onApply(batch.items)
  }
  return createPortal(
    <dialog
      ref={dialog}
      className="hm-dialog"
      aria-label={tr('多图色彩统一')}
      onCancel={(e) => {
        e.preventDefault()
        onClose()
      }}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.altKey || e.metaKey || e.ctrlKey || (e.target as HTMLElement).closest('input, select')) return
        if (e.code === 'Space') {
          e.preventDefault()
          hold(true)
        } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
          e.preventDefault()
          navigate(e.key === 'ArrowLeft' ? -1 : 1)
        }
      }}
      onKeyUp={(e) => {
        e.stopPropagation()
        if (e.code === 'Space') {
          if (!(e.target as HTMLElement).closest('input,select')) e.preventDefault()
          hold(false)
        }
      }}
    >
      <header className="hm-header">
        <Images size={18} />
        <strong>{tr('多图色彩统一')}</strong>
        <span>{scope.chosen.length > 1 ? tr('以已编辑的参考图为准，逐张调整') : tr('勾选下方照片参与统一')}</span>
        <div className="hm-tabs" role="group" aria-label={tr('统一范围')}>
          <button
            aria-pressed={!project}
            disabled={scope.chosen.length < 2}
            onClick={() => changeScope(false)}
          >
            {tr('选中照片 ·')} {scope.chosen.length}
          </button>
          <button aria-pressed={project} onClick={() => changeScope(true)}>
            {tr('整个项目 ·')} {scope.all.length}
          </button>
        </div>
        <button className="hm-close" title={tr('关闭')} aria-label={tr('关闭')} onClick={onClose}>
          <X size={17} />
        </button>
      </header>
      <div className="hm-work">
        {active ? (
          <section className="hm-main" aria-label={tr('统一预览')}>
            <Review
              source={source}
              target={active}
              choose={choose}
              position={position}
              count={targets.length}
              navigate={navigate}
              sourceReading={original}
              targetReading={readings.get(active.id)}
              reference={ref?.before}
              before={visible?.before}
              image={after?.image}
              error={after?.error}
              pending={after?.pending}
              notice={currentPlan?.notice}
              peek={peek}
              hold={hold}
            />
            <div className="hm-targets">
              <div className="hm-toolbar">
                <label>
                  <input
                    type="checkbox"
                    checked={batch.included === targets.length}
                    ref={(el) => {
                      if (el) el.indeterminate = batch.included > 0 && batch.included < targets.length
                    }}
                    onChange={(e) => omit(e.target.checked ? empty : new Set(targets.map((p) => p.id)))}
                  />
                  {tr('全选目标')}
                </label>
                <span>
                  {tr('已选')} {batch.included} / {targets.length}
                </span>
                {batch.review.length > 0 && (
                  <button
                    className="hm-inspect"
                    title={tr('切换到下一张混合光源、过曝或暗部不足的照片')}
                    onClick={checkNext}
                  >
                    {tr('待复核')} {batch.review.length}
                  </button>
                )}
                {working && <progress value={done} max={total} />}
                <span role="status">
                  {broken
                    ? tr('请更换参考图')
                    : working
                      ? (scan ? tr('分析中 ') : tr('已分析 ')) + done + ' / ' + total
                      : batch.included === 0
                        ? tr('请选择目标照片')
                        : tr('分析完成')}
                </span>
                {failed && (
                  <button onClick={retry} title={tr('重新读取并分析')}>
                    <RefreshCcw size={13} />
                    {tr('重试')}
                  </button>
                )}
                {working && (
                  <button onClick={() => run(!scan)}>
                    {scan ? (
                      <>
                        <Pause size={13} />
                        {tr('暂停')}
                      </>
                    ) : (
                      <>
                        <Play size={13} />
                        {tr('继续分析')}
                      </>
                    )}
                  </button>
                )}
              </div>
              <Film
                key={String(project)}
                list={targets}
                source={source}
                reference={ref?.before}
                active={active}
                rows={batch.rows}
                show={show}
                toggle={toggle}
              />
            </div>
          </section>
        ) : (
          <div className="hm-empty">
            <Images size={28} />
            {tr('请在同一项目中准备至少两张照片。')}
          </div>
        )}
        <Controls
          current={active}
          plan={currentPlan}
          options={options}
          set={(next) => {
            change(next)
            if (next === defaults) override(shared)
          }}
          individual={individual}
          adjust={(value) => {
            if (!active) return
            const next = new Map(overrides)
            if (value === undefined) next.delete(active.id)
            else next.set(active.id, value)
            override(next)
          }}
          included={included}
          toggle={() => active && toggle(active.id)}
        />
      </div>
      <footer className="hm-foot">
        <div>
          <span>{tr('参考图保持不变，应用后可整批撤销')}</span>
          {!!batch.skipped && <span className="hm-warn">{tr('已跳过')} {tr('{0} 张', batch.skipped)}</span>}
          {!!batch.protectedCount && <span>{tr('保留手调')} {tr('{0} 张', batch.protectedCount)}</span>}
          {!!batch.unchanged && <span>{tr('无变化')} {tr('{0} 张', batch.unchanged)}</span>}
        </div>
        <button onClick={onClose}>{tr('取消')}</button>
        <button className="primary" disabled={!ready} onClick={apply}>
          {tr('应用到')} {tr('{0} 张', batch.items.length)}
        </button>
      </footer>
    </dialog>,
    document.body,
  )
}
