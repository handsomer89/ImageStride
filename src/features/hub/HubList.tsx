import { tr } from '../../i18n/index'
import { useImperativeHandle, useLayoutEffect, useRef, useState, type KeyboardEvent, type Ref } from 'react'
import { ChevronRight } from 'lucide-react'
import type { HubEntry } from '../../core/hub'
import type { HubStats } from '../../core/hubSources'
import { RowMetric, type Order } from './HubFeedback'
import type { useHubPages } from './useHubPages'

export type HubListHandle = { focus: () => void; reset: () => void }
type Props = {
  ref: Ref<HubListHandle>
  rows: HubEntry[]
  entry: HubEntry
  pages: Pick<ReturnType<typeof useHubPages>, 'more' | 'next' | 'pagePending' | 'pageError'>
  stats?: HubStats
  order: Order
  disabled: boolean
  choose: (row: HubEntry) => void
  back: () => void
}

// One viewport plus overscan fits within 24 rows, even at the dialog's
// maximum height. Spacers preserve the scroll range for a large search table.
const limit = 24
const height = 60
export function HubList({ ref, rows, entry, pages, stats, order, disabled, choose, back }: Props) {
  const pane = useRef<HTMLDivElement>(null)
  const [offset, setOffset] = useState(0)
  const [destination, go] = useState<number>()
  const active = rows.indexOf(entry)
  const first = Math.min(Math.max(0, rows.length - limit), Math.max(0, offset - 6))
  const end = Math.min(first + limit, rows.length)

  function reveal(index: number) {
    const node = pane.current!
    const top = index * height
    if (top < node.scrollTop) node.scrollTop = top
    else if (top + height > node.scrollTop + node.clientHeight)
      node.scrollTop = top + height - node.clientHeight
    setOffset(Math.floor(node.scrollTop / height))
  }

  useImperativeHandle(ref, () => ({
    focus: () => go(active),
    reset() {
      go(undefined)
      pane.current?.scrollTo(0, 0)
      setOffset(0)
    },
  }))
  useLayoutEffect(() => reveal(active), [active])
  useLayoutEffect(() => {
    if (destination === undefined || disabled) return
    if (destination >= rows.length && pages.more) {
      if (!pages.pagePending && !pages.pageError) void pages.next()
      return
    }
    const index = Math.min(destination, rows.length - 1)
    reveal(index)
    const node = pane.current!.querySelector<HTMLButtonElement>('[data-row="' + index + '"]')
    if (!node) return // The next render brings the requested row into the window.
    if (index !== active) choose(rows[index])
    node.focus({ preventScroll: true })
    go(undefined)
  }, [destination, first, rows, active, pages, disabled, choose])
  function move(e: KeyboardEvent) {
    if (e.nativeEvent.isComposing || disabled) return
    if (!['ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'].includes(e.key)) return
    e.preventDefault()
    e.stopPropagation()
    const index = e.target === pane.current ? offset : active
    if (e.key === 'ArrowUp' && index === 0) return back()
    if (e.key === 'Home') go(0)
    else if (e.key === 'End') go(rows.length - 1)
    else {
      const step = e.key.startsWith('Page') ? limit : 1
      go(Math.max(0, index + (e.key.endsWith('Up') ? -step : step)))
    }
  }
  return (
    <>
      <div
        className="hub-list"
        ref={pane}
        role="group"
        aria-label={tr('共享资源')}
        tabIndex={active >= first && active < end ? -1 : 0}
        onKeyDown={move}
        onScroll={(e) => {
          const { scrollHeight, scrollTop, clientHeight } = e.currentTarget
          setOffset(Math.floor(scrollTop / height))
          if (
            !disabled &&
            pages.more &&
            !pages.pagePending &&
            !pages.pageError &&
            scrollTop + clientHeight >= scrollHeight - 2
          )
            void pages.next()
        }}
      >
        <div aria-hidden style={{ height: first * height }} />
        {rows.slice(first, end).map((row, i) => (
          <button
            key={row.id}
            data-row={first + i}
            style={{ height: height - 2 }}
            aria-pressed={row === entry}
            tabIndex={row === entry ? 0 : -1}
            disabled={disabled}
            title={row.title}
            onClick={() => {
              go(undefined)
              choose(row)
            }}
          >
            <span>
              <b>{row.title}</b>
              <small>
                {row.category} · {row.author}
              </small>
            </span>
            {stats && order !== 'default' ? (
              <RowMetric entry={row} order={order} stats={stats} />
            ) : (
              <ChevronRight size={15} />
            )}
          </button>
        ))}
        <div aria-hidden style={{ height: (rows.length - end) * height }} />
      </div>
      {pages.pagePending && (
        <small role="status" className="hub-page-note">
          {tr('正在读取下一页…')}
        </small>
      )}
      {pages.pageError && (
        <div className="hub-page-note" role="alert">
          <span title={tr(pages.pageError)}>{tr(pages.pageError)}</span>
          <button disabled={disabled} onClick={pages.next}>
            {tr('重试下一页')}
          </button>
        </div>
      )}
    </>
  )
}
