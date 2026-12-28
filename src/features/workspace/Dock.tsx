import { shortcut, tr } from '../../i18n/index'
import { useRef, type KeyboardEvent } from 'react'
import {
  GripHorizontal,
  GripVertical,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  ChevronsUp,
  ChevronsDown,
  Move,
  Pin,
  PanelsLeftBottom,
} from 'lucide-react'
import { desktop } from '../../platform/desktop'
import { labels, names, isSide, clamp, standard, type Part, type Box, type Layout } from './layout.ts'
import { limits } from './geometry.ts'
import type { Workspace } from './useWorkspace'

type Props = { ws: Workspace }
export function Grip({
  ws,
  part,
  vertical = false,
  label,
}: {
  ws: Workspace
  part: Part
  vertical?: boolean
  label?: string
}) {
  const moved = useRef(false)
  const Icon = vertical ? GripVertical : GripHorizontal
  const name = names[part]
  return (
    <button
      type="button"
      className="ws-grip"
      data-part={part}
      aria-label={tr('移动{0}', tr(name))}
      aria-haspopup="dialog"
      aria-expanded={ws.menu?.part === part}
      title={tr('拖动{0}，单击选择停靠位置{1}', tr(name), (part === 'panel' && desktop ? tr('或独立窗') : ''))}
      onPointerDown={(e) => {
        moved.current = false
        ws.drag(e, part, () => {
          moved.current = true
        })
      }}
      onClick={(e) => {
        if (!moved.current || e.detail === 0) ws.show(part, e.currentTarget)
      }}
      onContextMenu={(e) => {
        e.preventDefault()
        ws.show(part, e.currentTarget)
      }}
    >
      <Icon size={15} />
      {label && <span>{tr(label)}</span>}
    </button>
  )
}

export function PanelBar({ ws, active, shelf }: Props & { active: string; shelf?: boolean }) {
  const { panel } = ws.layout
  const collapsed = ws.grid.panelCollapsed
  const Icon =
    panel === 'floating'
      ? collapsed
        ? ChevronsDown
        : ChevronsUp
      : panel === 'left'
        ? collapsed
          ? PanelLeftOpen
          : PanelLeftClose
        : collapsed
          ? PanelRightOpen
          : PanelRightClose
  const title = collapsed ? '展开参数面板' : '收起参数面板'
  return (
    <div className="ws-dock-bar">
      {shelf ? (
        <ShelfBar ws={ws} />
      ) : (
        <Grip ws={ws} part="panel" label={panel === 'floating' ? active : undefined} />
      )}
      <div className="ws-guard-shortcut" />
      {desktop && panel === 'floating' && !collapsed && (
        <button
          type="button"
          className="ws-open-inspector"
          aria-label={tr('独立参数窗口')}
          title={tr('在独立窗口打开，可拖到副屏')}
          onClick={ws.detach}
        >
          <PanelsLeftBottom size={14} />
          {tr('独立窗')}
        </button>
      )}
      {panel === 'floating' && (
        <button aria-label={tr('停靠到右侧')} title={tr('停靠到右侧')} onClick={() => ws.dock('panel', 'right')}>
          <Pin size={13} />
        </button>
      )}
      <button
        type="button"
        className="ws-fold-panel"
        title={tr(title) + shortcut(' · Ctrl + B')}
        aria-label={tr(title)}
        aria-expanded={!collapsed}
        aria-keyshortcuts="Control+B"
        onClick={ws.togglePanel}
      >
        <Icon size={15} />
      </button>
    </div>
  )
}

export function ShelfBar({ ws }: Props) {
  return (
    <div className="ws-shelf-bar">
      <Grip ws={ws} part="presets" />
    </div>
  )
}

export const boxStyle = ({ x: left, y: top, width, height }: Box) => ({ left, top, width, height })

export function DropPreview({ ws }: Props) {
  const drop = ws.drop
  if (!drop) return null
  const { part, position, box, at } = drop
  const title = tr(names[part]) + (position ? ' · ' + tr(labels[position]) : tr(' · 松开取消'))
  return (
    <div className="ws-drop" aria-hidden="true" data-target={position ?? 'cancel'}>
      {box && <div className="ws-proposed" style={boxStyle(box)} />}
      <div className="ws-directions">
        {part !== 'panel' && part !== 'presets' && <span data-at="top">{tr('顶部')}</span>}
        <span data-at="left">{tr('左侧')}</span>
        <span data-at="right">{tr('右侧')}</span>
        {part === 'film' && <span data-at="bottom">{tr('底部')}</span>}
        {part === 'panel' && <span data-at="floating">{tr('画布内浮动')}</span>}
      </div>
      <span
        className="ws-target"
        style={{ left: clamp(at.x, 98, ws.room.width - 98), top: clamp(at.y + 30, 16, ws.room.height - 18) }}
      >
        <Move size={13} />
        {tr(title)}
      </span>
    </div>
  )
}

type Axis = 'width' | 'height'
type SizeControl = {
  axis: Axis
  value: number
  min: number
  max: number
  title: string
  invert: boolean
  assign: (v: number) => Partial<Layout>
  reset: () => Partial<Layout>
}
function dimension(ws: Workspace, part: 'panel' | 'film' | 'presets', axis: Axis): SizeControl {
  const { grid: g, current: l } = ws
  const invert =
    part === 'film'
      ? l.film === 'right' || l.film === 'bottom'
      : part === 'presets'
        ? g.presetSide === 'right'
        : l.panel === 'right'
  const shared = { axis, invert, title: tr(axis === 'width' ? '调整{0}宽度' : '调整{0}高度', tr(names[part])) }
  if (part === 'film') {
    const field = isSide(l.film) ? 'filmWidth' : 'filmHeight'
    return {
      ...shared,
      value: g.film,
      min: g.filmMin,
      max: g.filmMax,
      assign: (v) => ({ [field]: v }),
      reset: () => ({ [field]: 0 }),
    }
  }
  if (part === 'presets')
    return {
      ...shared,
      value: g.presets,
      min: limits.presetWidth[0],
      max: g.presetMax,
      assign: (v) => ({ presetWidth: v }),
      reset: () => ({ presetWidth: 0 }),
    }
  if (l.panel === 'floating') {
    // Keep the fixed corner in place while changing the opposite edge.
    const current = g.float
    const extent = ws.room[axis],
      anchor = axis === 'width' ? 'x' : 'y'
    const assign = (v: number) => {
      const pivot = clamp((current[anchor] - 8) / Math.max(1, extent - 16 - v), 0, 1)
      return { floating: { ...l.floating, [axis]: v, [anchor]: pivot } }
    }
    return {
      ...shared,
      value: current[axis],
      min: axis === 'width' ? 318 : 350,
      max: Math.max(current[axis], Math.min(axis === 'width' ? 600 : 4096, extent - current[anchor] - 8)),
      assign,
      reset: () => assign(standard.floating[axis]),
    }
  }
  return {
    ...shared,
    value: g.panel,
    min: g.panelMin,
    max: g.panelMax,
    assign: (v) => ({ panelWidth: v }),
    reset: () => ({ panelWidth: 0 }),
  }
}

export function Divider({
  ws,
  part,
  axis = 'width',
}: Props & { part: 'panel' | 'film' | 'presets'; axis?: Axis }) {
  const d = dimension(ws, part, axis)
  const vertical = d.axis === 'width'
  const patch = (diff: number) => d.assign(clamp(d.value + (d.invert ? -diff : diff), d.min, d.max))
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const sign =
      e.key === (vertical ? 'ArrowRight' : 'ArrowDown')
        ? 1
        : e.key === (vertical ? 'ArrowLeft' : 'ArrowUp')
          ? -1
          : 0
    if (sign) ws.set(patch(sign * (e.shiftKey ? 32 : 8)))
    else if (e.key === 'Home') ws.set(d.assign(d.min))
    else if (e.key === 'End') ws.set(d.assign(d.max))
    else if (e.key === 'Enter') ws.set(d.reset())
    else return
    e.preventDefault()
    e.stopPropagation()
  }
  const edge = vertical ? (d.invert ? 'left' : 'right') : d.invert ? 'top' : 'bottom'
  return (
    <div
      role="separator"
      className="ws-divider"
      data-edge={edge}
      tabIndex={0}
      aria-orientation={vertical ? 'vertical' : 'horizontal'}
      aria-valuemin={d.min}
      aria-valuemax={d.max}
      aria-valuenow={d.value}
      aria-label={tr(d.title)}
      aria-valuetext={tr('{0} 像素', d.value)}
      title={tr('{0}，双击恢复自动尺寸', tr(d.title))}
      onPointerDown={(e) => ws.resize(e, (dx, dy) => patch(vertical ? dx : dy))}
      onKeyDown={onKey}
      onDoubleClick={() => ws.set(d.reset())}
    />
  )
}
