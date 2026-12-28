import { tr } from '../../i18n/index'
import { useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  Brush,
  Columns2,
  RotateCw,
  ChevronDown,
  ChevronRight,
  Eraser,
  Eye,
  EyeOff,
  ShieldCheck,
  ShieldOff,
  Trash2,
  LoaderCircle,
} from 'lucide-react'
import { guardDefaults, type GuardEdit } from '../../engine/guard'
import { changesShape } from '../../engine/guard/automatic'
import { cutoutLabels } from '../../engine/masks/cutout'
import { MaskTools, type MaskProps } from '../masks/MaskTools'
import { Slider } from '../editor/Adjust'
import type { AutoGuard } from './useAutoGuard'
import './guard.css'

type Props = MaskProps & {
  auto: AutoGuard
  liquify: boolean
  reveal: boolean
  onRevealed: () => void
  compare: boolean
  onCompare: (active: boolean) => void
}

export default function GuardPanel(props: Props) {
  const { base, edit, auto, liquify, onChange, overlay, onOverlay, brush, setBrush, compare, onCompare } =
    props
  const settings = edit.guard
  const enabled = settings?.enabled ?? !base.guardPaused
  const [expanded, setExpanded] = useState(false)
  const card = useRef<HTMLElement>(null)
  const [shortcut, showShortcut] = useState<HTMLElement>()
  // Keep a path back to the guard alongside the grip when editing lower
  // groups. A second sticky bar would cover controls on short displays.
  useLayoutEffect(() => {
    const section = card.current!
    const scroll = section.closest<HTMLElement>('.inspector')
    const slot = scroll?.parentElement?.querySelector<HTMLElement>('.ws-guard-shortcut')
    if (!slot || !scroll || !section.firstElementChild) return
    const observer = new IntersectionObserver(
      ([entry]) => {
        showShortcut(
          !entry.isIntersecting && entry.boundingClientRect.bottom <= (entry.rootBounds?.top ?? 0)
            ? slot
            : undefined,
        )
      },
      { root: scroll },
    )
    observer.observe(section.firstElementChild)
    return () => observer.disconnect()
  }, [])
  const controls = useId()
  const shown = typeof overlay === 'object' && overlay.layer === 'freeze'
  useLayoutEffect(() => {
    if (liquify) card.current?.scrollIntoView({ block: 'start' })
  }, [liquify])
  useLayoutEffect(() => {
    if (!props.reveal) return
    setExpanded(true)
    card.current?.scrollIntoView({ block: 'start' })
    props.onRevealed()
  }, [props.reveal])

  function endBrush() {
    if (brush?.layer === 'guard' || brush?.layer === 'freeze') setBrush(null)
    if (typeof overlay === 'object' && (overlay.layer === 'guard' || overlay.layer === 'freeze'))
      onOverlay(false)
  }

  function update(changes: Partial<GuardEdit>, title?: string) {
    if (!settings) return
    const { automatic: _automatic, ...manual } = settings
    onChange({ ...base, guard: { ...manual, ...changes } }, title)
  }

  function regenerate() {
    endBrush()
    if (compare) onCompare(false)
    auto.create()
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
        onCommit={(n) => {
          if (field === 'strength' && !n && compare) onCompare(false)
          update({ [field]: n }, name)
        }}
      />
    )
  }
  const state = auto.pending
    ? 'pending'
    : !enabled
      ? 'paused'
      : settings
        ? settings.strength
          ? 'ready'
          : 'zero'
        : !auto.available
          ? 'missing'
          : auto.error
            ? 'failed'
            : 'auto'
  const idle = state === 'auto' && changesShape(base)
  const manualOff = (liquify || edit.warps.length > 0) && state === 'ready' && !settings?.manual
  const caption = {
    paused: '已暂停 · 不保护背景',
    pending: '正在分离人物与背景…',
    missing: '需安装模型才能保护背景',
    failed: '人物分离失败 · 暂未保护',
    zero: '力度为 0 · 暂未保护',
    auto: idle ? '当前形变尚未保护' : '首次塑形或液化时自动保护',
    ready: manualOff ? '未应用于手动液化' : tr('已保护 · 力度 {0}', settings?.strength),
  }[state]
  const hint = settings
    ? tr(
        '人物蒙版 {0} × {1} · 保护力度 {2} · 修复范围 {3}',
        settings.matte.w,
        settings.matte.h,
        settings.strength,
        settings.range ?? 0,
      ) + tr(settings.manual ? ' · 包含手动液化' : ' · 仅人像塑形')
    : tr(auto.error ?? '瘦脸、调整身形或手动液化时，尽量保持背景直线与纹理原位')
  return (
    <section ref={card} className="guard-panel" data-state={state} aria-label={tr('液化背景修复')}>
      {shortcut &&
        createPortal(
          <button
            type="button"
            className="guard-return"
            aria-label={tr('返回液化背景修复')}
            title={tr('液化背景修复 · {0}', tr(caption))}
            data-state={state}
            onClick={() => {
              card.current?.scrollIntoView({ block: 'start' })
              card.current?.querySelector<HTMLButtonElement>('.guard-title')?.focus({ preventScroll: true })
            }}
          >
            {enabled ? <ShieldCheck size={13} /> : <ShieldOff size={13} />}
            {state === 'ready' && !manualOff
              ? tr('背景已保护')
              : state === 'auto' && !idle
                ? tr('自动保护')
                : state === 'paused'
                  ? tr('保护已暂停')
                  : state === 'pending'
                    ? tr('正在分离')
                    : tr('背景未保护')}
          </button>,
          shortcut,
        )}
      <div className="guard-header">
        <button
          className="guard-title"
          title={hint}
          aria-expanded={expanded}
          aria-controls={expanded ? controls : undefined}
          onClick={() => {
            if (expanded) endBrush()
            setExpanded(!expanded)
          }}
        >
          <span className="guard-icon" aria-hidden="true">
            {state === 'pending' ? (
              <LoaderCircle size={17} />
            ) : enabled ? (
              <ShieldCheck size={17} />
            ) : (
              <ShieldOff size={17} />
            )}
          </span>
          {tr('液化背景修复')}
          {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
        </button>
        <label className="guard-switch" title={enabled ? tr('暂停背景保护') : tr('启用背景保护')}>
          <input
            type="checkbox"
            aria-label={tr('启用背景保护')}
            aria-describedby={controls + '-state'}
            checked={enabled}
            onChange={(e) => {
              endBrush()
              if (compare) onCompare(false)
              auto.toggle(e.target.checked)
            }}
          />
        </label>
      </div>
      <div className="guard-summary">
        <span id={controls + '-state'} role="status" title={hint}>
          {tr(caption)}
        </span>
        {state === 'missing' ? (
          <button onClick={regenerate}>{tr('安装模型')}</button>
        ) : state === 'failed' ? (
          <button onClick={regenerate}>{tr('重试')}</button>
        ) : idle ? (
          <button onClick={regenerate}>{tr('立即保护')}</button>
        ) : state === 'zero' ? (
          <button onClick={() => update({ strength: guardDefaults.strength }, '恢复保护力度')}>
            {tr('恢复力度')}
          </button>
        ) : manualOff ? (
          <button onClick={() => update({ manual: true }, '手动液化背景保护')}>{tr('应用')}</button>
        ) : (
          state === 'ready' && (
            <button
              aria-label={tr('对比背景保护')}
              aria-pressed={compare}
              onClick={() => {
                endBrush()
                onCompare(!compare)
              }}
            >
              <Columns2 size={13} />
              {compare ? tr('退出对比') : tr('对比')}
            </button>
          )
        )}
      </div>
      {expanded && (
        <div className="guard-body" id={controls}>
          {settings ? (
            <>
              {auto.error && (
                <small className="mask-caption" role="status">
                  {tr('重新分离失败，已保留原人物选区和冻结区域。')} {tr(auto.error)}
                </small>
              )}
              <fieldset disabled={!settings.enabled}>
                {slider('strength', '保护力度', 0)}
                {slider('range', '修复范围', -100)}
                <label>
                  <input
                    type="checkbox"
                    checked={settings.manual}
                    onChange={(e) => update({ manual: e.target.checked }, '手动液化背景保护')}
                  />
                  {tr('应用于手动液化')}
                </label>
                <div className="guard-label">
                  <i />
                  {tr('人物选区')} · {tr(cutoutLabels[settings.quality])}
                </div>
                <MaskTools controls={props} layer="guard" />
                <div className="guard-label freeze">
                  <i />
                  {tr('冻结区域')}
                  <button
                    title={tr('清除冻结区域')}
                    aria-label={tr('清除冻结区域')}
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
                    {shown ? <EyeOff size={14} /> : <Eye size={14} />}{tr('显示冻结区')}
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
                        {mode === 'add' ? tr('冻结') : tr('解冻')}
                      </button>
                    )
                  })}
                </div>
                <small className="mask-caption">
                  {tr('蓝色人物跟随美型，红色冻结区固定不动。显示选区时暂时还原形变，隐藏后查看修复效果。')}
                </small>
              </fieldset>

              <div className="guard-actions">
                <button onClick={regenerate} disabled={auto.pending}>
                  <RotateCw size={13} />
                  {auto.available ? tr('重新分离人物') : tr('安装分割模型')}
                </button>
                <button
                  onClick={() => {
                    endBrush()
                    if (compare) onCompare(false)
                    setExpanded(false)
                    onChange({ ...base, guard: undefined, guardPaused: true }, '移除背景保护')
                  }}
                >
                  <Trash2 size={13} />
                  {tr('移除背景保护')}
                </button>
              </div>
            </>
          ) : (
            <>
              <small className="mask-caption">
                {state === 'failed'
                  ? tr(auto.error)
                  : tr('分离人物后，可调整保护力度、修正轮廓或冻结背景中的门框和直线。')}
              </small>
              {auto.available && !auto.pending && state !== 'failed' && !idle && (
                <button className="guard-create" onClick={regenerate}>
                  <ShieldCheck size={14} />
                  {tr('智能分离人物')}
                </button>
              )}
            </>
          )}
        </div>
      )}
    </section>
  )
}
