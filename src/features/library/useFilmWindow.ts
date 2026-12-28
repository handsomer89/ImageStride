import { useCallback, useLayoutEffect, useRef, useState } from 'react'

type Range = { start: number; end: number; before: number; after: number }

// Small sets fit in one inexpensive pass. For long sets, mount only a few
// rows around the viewport. Measure the actual CSS layout so gallery scaling,
// dock height and the one/two-column side rail share the same calculation.
export function useFilmWindow(count: number, grid: boolean) {
  const rail = useRef<HTMLDivElement>(null)
  const active = useRef<HTMLDivElement>(null)
  const revealing = useRef(false)
  const focus = useRef(false)
  const [range, setRange] = useState<Range>()
  const requested = useRef<Range | undefined>(undefined)
  const limited = count > 64

  const refresh = useCallback((target = -1) => {
    const list = rail.current
    if (!limited || !list || !list.clientWidth) return
    const box = list.querySelector('.fs-item')?.getBoundingClientRect()
    if (!box?.width || !box.height) return
    const css = getComputedStyle(list)
    const columns = grid ? css.gridTemplateColumns.split(' ').length : 1
    const gap = parseFloat(grid ? css.rowGap : css.columnGap)
    const step = (grid ? box.height : box.width) + gap
    const view = grid ? list.clientHeight : list.clientWidth
    const top = grid ? list.scrollTop - parseFloat(css.paddingTop) : list.scrollLeft - parseFloat(css.paddingLeft)
    const rows = Math.ceil(count / columns)
    // Home, End, filtering and sorting can change the selection by many
    // pages. Mount its destination before scrollIntoView runs.
    const row = Math.floor(target / columns)
    const offset = target < 0 ? top : Math.min(row * step, Math.max(top, (row + 1) * step - view))
    const margin = Math.ceil(160 / step) + 1
    const first = Math.max(0, Math.min(rows - 1, Math.floor(offset / step) - margin))
    const last = Math.min(rows, Math.ceil((offset + view) / step) + margin)
    const start = first * columns
    const end = Math.min(count, last * columns)
    // Each spacer is itself a flex/grid item and already contributes a gap.
    const before = Math.max(0, first * step - gap)
    const after = Math.max(0, (rows - last) * step - gap)
    const prev = requested.current
    if (prev && prev.start === start && prev.end === end && prev.before === before && prev.after === after)
      return false
    requested.current = { start, end, before, after }
    setRange(requested.current)
    return true
  }, [count, grid, limited])

  const reveal = useCallback((position: number) => {
    // The card can already be mounted but in the wrong place while the old
    // spacers are being replaced (for example after changing thumbnail size).
    revealing.current = position >= 0 && !!refresh(position)
    if (position >= 0 && !revealing.current)
      active.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [refresh])

  useLayoutEffect(() => {
    const list = rail.current
    if (!list || !limited) return
    refresh()
    const observer = new ResizeObserver(() => {
      if (active.current) reveal(Number(active.current.getAttribute('aria-posinset')) - 1)
      else refresh()
    })
    observer.observe(list)
    return () => observer.disconnect()
  }, [limited, refresh, reveal])

  useLayoutEffect(() => {
    const item = active.current
    if (!item) return
    if (revealing.current) {
      item.scrollIntoView({ block: 'nearest', inline: 'nearest' })
      revealing.current = false
    }
    if (focus.current) {
      item.querySelector<HTMLButtonElement>('.fs-photo')?.focus({ preventScroll: true })
      focus.current = false
    }
  })

  // Seed both layouts with a few measurable rows even after a filter has
  // removed the complete previous window. A resize can change the axis.
  const slice = limited && range && range.start < count
    ? range
    : { start: 0, end: limited ? 32 : count, before: 0, after: 0 }
  return { rail, active, focus, refresh, reveal, ...slice }
}
