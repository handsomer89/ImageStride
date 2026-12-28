import { tr } from '../../i18n/index'
import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { LucideIcon } from 'lucide-react'
import type { Edit, Photo } from '../../core/model'
import type { Panel } from './Adjust'
import { adjustedPanels } from './panelActivity'
import { movePanel, panelOrder } from './panelOrder'
import { useRailDrag } from './useRailDrag'
import './panelRail.css'

type Props = {
  panels: readonly (readonly [Panel, LucideIcon])[]
  desktop: boolean
  photo?: Photo
  edit: Edit
  active: Panel
  onSelect: (name: Panel) => void
  side?: 'left' | 'right'
  collapsed?: boolean
  order?: readonly string[]
  onOrder?: (items: string[]) => void
}

export default function PanelRail({
  panels,
  desktop,
  photo,
  edit,
  active,
  onSelect,
  side = 'right',
  collapsed = false,
  order,
  onOrder,
}: Props) {
  const adjusted = useMemo(() => photo && adjustedPanels(edit, photo, desktop), [edit, photo, desktop])
  const { all, visible, icons } = useMemo(() => {
    const icons = new Map(panels)
    const all = panelOrder([...icons.keys()], order)
    const visible = desktop ? all : all.filter((p) => !['背景', '光影', '衣物'].includes(p))
    return { all, visible, icons }
  }, [panels, desktop, order])
  const rail = useRef<HTMLElement>(null)
  const restore = useRef<Panel>(undefined)
  const [announcement, announce] = useState('')
  const movable = onOrder && visible.length > 1
  function move(from: number, to: number) {
    const next = movePanel(all, visible, from, to)
    if (!onOrder || next === all) return
    restore.current = visible[from]
    onOrder(next)
    announce(tr('{0}已移至第 {1} 位', tr(visible[from]), (to + 1)))
  }
  const { press, insert, ignoreClick } = useRailDrag(movable ? move : undefined)
  useLayoutEffect(() => {
    const node = rail.current!
    const items = [...node.querySelectorAll<HTMLButtonElement>('button[data-panel]')]
    const reveal = (name: Panel) => {
      const target = items.find((button) => button.dataset.panel === name)
      if (!target || !node.clientHeight) return
      const r = target.getBoundingClientRect()
      const area = node.getBoundingClientRect()
      if (r.top < area.top) node.scrollTop += r.top - area.top - 4
      else if (r.bottom > area.bottom) node.scrollTop += r.bottom - area.bottom + 4
      return target
    }
    const focus = restore.current
    restore.current = undefined
    if (focus) reveal(focus)?.focus({ preventScroll: true })
    else reveal(active)
    let height = node.clientHeight
    const resize = new ResizeObserver(() => {
      if (height !== node.clientHeight) reveal(active)
      height = node.clientHeight
    })
    resize.observe(node)
    return () => resize.disconnect()
  }, [active, collapsed, side, visible.join('|')])
  return (
    <nav
      ref={rail}
      className="panel-rail"
      aria-label={tr('精修面板')}
      data-side={side}
      data-collapsed={collapsed}
      data-sorting={!!insert}
    >
      {visible.map((name, i) => {
        const Icon = icons.get(name)!
        const changed = adjusted?.has(name)
        const drop = insert && insert.to === i && insert.from !== i
        return (
          <button
            type="button"
            key={name}
            className={active === name ? 'active' : ''}
            data-panel={name}
            data-moving={insert?.from === i || undefined}
            data-drop={drop ? (insert.from > i ? 'before' : 'after') : undefined}
            data-adjusted={!!changed}
            aria-current={active === name ? 'page' : undefined}
            aria-description={changed ? tr('已调整') : undefined}
            aria-keyshortcuts={movable ? 'Alt+ArrowUp Alt+ArrowDown' : undefined}
            title={insert ? undefined : changed ? tr('{0} · 已调整', tr(name)) : tr(name)}
            onPointerDown={(e) => press(e, i)}
            onClick={(e) => {
              if (!ignoreClick(e.detail)) onSelect(name)
            }}
            onKeyDown={(e) => {
              if (!movable || insert || e.ctrlKey || e.metaKey) return
              if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
                e.preventDefault()
                e.stopPropagation()
                move(i, i + (e.key === 'ArrowUp' ? -1 : 1))
              }
            }}
          >
            <span className="rail-icon" aria-hidden="true">
              <Icon size={21} />
              {changed && <i className="rail-adjusted" />}
            </span>
            {tr(name)}
          </button>
        )
      })}
      <span className="rail-position" aria-live="polite" aria-atomic="true">
        {tr(announcement)}
      </span>
    </nav>
  )
}
