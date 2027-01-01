import { tr } from '../../i18n/index'
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import {
  ArrowDownWideNarrow,
  ArrowRightToLine,
  Check,
  ChevronDown,
  Columns2,
  Download,
  Eye,
  EyeOff,
  Ellipsis,
  Heart,
  ImagePlus,
  ListFilter,
  PanelsLeftBottom,
  Plus,
  Scan,
  SlidersHorizontal,
  Square,
  SquareCheck,
  SquareMinus,
  ZoomIn,
  ZoomOut,
  Trash2,
  WandSparkles,
  FolderOpen,
  CopyPlus,
  Pencil,
  Tag,
} from 'lucide-react'
import { modified, type Photo } from '../../core/model'
import { Thumbnail } from './Thumbnail'
import { useFilmWindow } from './useFilmWindow'
import { desktop } from '../../platform/desktop'
import {
  colors,
  defaults,
  filters,
  sorters,
  displayOrder,
  galleryStep,
  kept,
  markFromKey,
  readBadges,
  parseView,
  planMark,
  selectedCopies,
  type Mark,
} from './selection'
import { BadgeChoices, FavoriteAction, FilmMenu, InfoAction, type FilmPopup } from './FilmMenu'
import { isSide, type FilmEdge } from '../workspace/layout'
import { DockHeader, FilmActions, FoldControl, type FilmActionsProps } from './FilmDock'
import PhotoInfoPanel from './PhotoInfoPanel'
import RenameCopyDialog from './RenameCopyDialog'
import './filmstrip.css'
import './library.css'
import './filmDock.css'

type Mode = 'single' | 'compare' | 'reference'
type SetMark = (id: string, changes: Mark, shift?: boolean) => void
type Props = FilmActionsProps & {
  side?: FilmEdge
  grip?: ReactNode
  collapsed?: boolean
  onToggleCollapsed?: () => void
  photos: Photo[]
  sourceRevision?: number
  current: Photo
  selected: string[]
  onSelect: (id: string, ctrl: boolean, shift: boolean) => void
  onOpen: (id: string) => void
  onImport?: () => void
  onMark: (id: string, changes: Mark) => void
  onCommitMarks?: (ids: string[], changes: Mark, title: string) => number
  shortcuts?: { current: ((event: KeyboardEvent) => boolean) | null }
  projectId?: string
  resetFilter?: number
  mode: Mode
  onMode: (mode: Mode) => void
  onAll: (ids: string[]) => void
  onPresetScopeEmpty?: (empty: boolean) => void
  onRef: (id: string) => void
  onRemove: (ids: string[]) => void
  onCull: () => void
  onCopy: (id: string) => void
  onRenameCopy: (id: string, stem: string) => string
  onCopyMany?: (ids: string[]) => void
  onFolder: () => void
  visibleIds?: { current: string[] }
}

const modes = [
  ['single', '单图', Square],
  ['compare', '对比', Columns2],
  ['reference', '参考', PanelsLeftBottom],
] as const

function ColorChoices({ photo, mark, batch }: { photo: Photo; mark: SetMark; batch?: boolean }) {
  return (
    <div className="fs-menu-colors">
      {tr('色标')}
      {Object.entries(colors).map(([label, color]) => (
        <button
          key={label}
          title={tr('{0}色标', tr(label))}
          aria-pressed={photo.label === label}
          style={{ background: color }}
          onClick={(e) => mark(photo.id, { label: !batch && photo.label === label ? '' : label }, e.shiftKey)}
        />
      ))}
      <button title={tr('清除色标')} onClick={(e) => mark(photo.id, { label: '' }, e.shiftKey)}>
        ×
      </button>
    </div>
  )
}

function Picker({
  title,
  options,
  value,
  onChange,
}: {
  title: string
  options: string[]
  value: string
  onChange: (v: string) => void
}) {
  const Icon = title === '排序' ? ArrowDownWideNarrow : ListFilter
  const active = value !== options[0]
  return (
    <label className="fs-picker" data-active={active} title={tr(title) + ' · ' + tr(value)}>
      <Icon size={15} />
      <span>{active ? tr(value) : tr(title)}</span>
      <ChevronDown size={12} />
      <select
        value={value}
        aria-label={tr(title)}
        onChange={(e) => {
          onChange(e.currentTarget.value)
          e.currentTarget.blur()
        }}
      >
        {options.map((o) => (
          <option key={o} value={o}>{tr(o)}</option>
        ))}
      </select>
    </label>
  )
}

const autoKey = 'ImageStride.MarkAdvance.v1'
const badgeKey = 'ImageStride.ThumbnailBadges.v1'
function preference(key: string) {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}
function persist(key: string, value: string) {
  try {
    localStorage.setItem(key, value)
  } catch {
    // A full or read-only profile still supports in-session culling.
  }
}

export default function Filmstrip({
  side = 'bottom',
  grip,
  collapsed = false,
  onToggleCollapsed,
  photos,
  sourceRevision = 0,
  current,
  selected,
  onSelect,
  onOpen,
  onImport,
  onMark,
  onCommitMarks,
  shortcuts,
  projectId,
  resetFilter,
  mode,
  onMode,
  gallery,
  onGallery,
  onPresetScopeEmpty,
  onAll,
  onRef,
  visibleIds,
  onRemove,
  onCull,
  onCopy,
  onRenameCopy,
  onCopyMany,
  onFolder,
}: Props) {
  const vertical = !gallery && isSide(side)
  const folded = !gallery && collapsed
  const [tight, setTight] = useState(false)
  const compact = vertical || tight
  const projectKey = projectId && 'ImageStride.FilmView.v1.' + projectId
  const [view, setView] = useState(() => parseView(projectKey ? preference(projectKey) : null))
  const { filter, sort } = view
  // Smart culling sets its own selection. Reveal those picks without
  // replacing them, retaining the project's current ordering. A different
  // project mounts with its own filter and ignores a previous cull token.
  const lastReset = useRef(resetFilter)
  useLayoutEffect(() => {
    if (resetFilter && resetFilter !== lastReset.current)
      setView((v) => (v.filter === defaults.filter ? v : { ...v, filter: defaults.filter }))
    lastReset.current = resetFilter
  }, [resetFilter])
  const [advance, toggleAdvance] = useState(() => preference(autoKey) === '1')
  const [badges, setBadges] = useState(() => readBadges(preference(badgeKey)))
  const [bulk, setBulk] = useState(false)
  const [message, notify] = useState('')
  const root = useRef<HTMLDivElement>(null)
  const colorShift = useRef(false)
  const [size, setSize] = useState(225)
  const [originals, setOriginals] = useState(false)
  const [popup, setPopup] = useState<FilmPopup | null>(null)
  const [naming, setNaming] = useState<string>()
  const renamed = naming ? photos.find((p) => p.id === naming && p.copyOf) : undefined
  const [info, showInfo] = useState<{ host: HTMLElement; context?: string }>()
  const closeInfo = useCallback(() => showInfo(undefined), [])
  const options = useRef<HTMLButtonElement>(null)
  const items = useMemo(() => displayOrder(photos, view), [photos, view])
  const grid = gallery || vertical
  const windowed = useFilmWindow(folded ? 0 : items.length, grid)
  const { rail, start, end } = windowed
  const spacer = (length: number) => length > 0 && (
    <div className="fs-offset" aria-hidden="true" style={grid ? { height: length } : { width: length }} />
  )
  const menuScroll = useRef({ x: 0, y: 0 })
  useLayoutEffect(() => {
    const list = rail.current
    if (popup && list) menuScroll.current = { x: list.scrollLeft, y: list.scrollTop }
  }, [popup])
  const thumbnails = useMemo(
    () => items.slice(start, end).map((photo) => ({ photo, changed: modified(photo.edit) })),
    [start, end, items],
  )
  const marked = useMemo(() => new Set(selected), [selected])
  const picked = useMemo(() => items.filter((p) => marked.has(p.id)), [items, marked])
  const count = picked.length
  const position = useMemo(() => items.findIndex((photo) => photo.id === current.id), [items, current.id])
  const inView = position >= 0
  const canBatch = inView && count > 1 && !!onCommitMarks
  const batch = bulk && canBatch
  const scope = useMemo(
    () => JSON.stringify([filter, sort, gallery, current.id, selected, picked.map((p) => p.id)]),
    [filter, sort, gallery, current.id, selected, picked],
  )
  const all = items.length > 0 && items.length === count && count === selected.length
  const menuPhoto = popup?.kind === 'photo' ? items.find((p) => p.id === popup.id) : undefined
  const contextBatch = menuPhoto ? selectedCopies(items, marked, menuPhoto.id) : []
  const inspected = info?.context ? items.find((p) => p.id === info.context) : current
  // Filters and favourites can hide the current photo or part of a selection.
  // Keep an open preset shelf scoped to visible photos, even when there are none.
  useLayoutEffect(() => {
    if (!onPresetScopeEmpty) return
    onPresetScopeEmpty(!items.length)
    if (!items.length || (inView && count === selected.length)) return
    onAll(count ? picked.map((p) => p.id) : [items[0].id])
  }, [onPresetScopeEmpty, scope, items.length])
  const allTitle = all ? '取消全选' : '全选当前显示的照片'
  const toggleAll = () => onAll(all ? [] : items.map((p) => p.id))

  function toggleAutoAdvance() {
    toggleAdvance(!advance)
    persist(autoKey, advance ? '0' : '1')
  }

  function openInfo(photo: Photo) {
    const host = root.current?.closest<HTMLElement>('main.work')
    if (host) showInfo({ host, context: photo.id === current.id ? undefined : photo.id })
  }
  // Right-click inspection is temporary. Navigation goes back to following
  // the active photo without modifying the user's selection or project.
  useLayoutEffect(() => {
    showInfo((previous) => (previous?.context ? { host: previous.host } : previous))
  }, [current.id, filter, gallery, !!inspected])

  // Expanded scope is a one-selection opt-in. It never crosses projects,
  // filters, changed selections or the transition to the single-image editor.
  useLayoutEffect(() => {
    setBulk(false)
  }, [scope])
  useEffect(() => notify(''), [gallery, filter, sort, current.id])
  useEffect(() => {
    if (projectKey) persist(projectKey, JSON.stringify(view))
  }, [view, projectKey])
  useEffect(() => {
    if (!message) return
    const id = window.setTimeout(() => notify(''), 2200)
    return () => window.clearTimeout(id)
  }, [message])

  function setFilter(filter: string) {
    const next = { ...view, filter }
    setView(next)
    const rows = displayOrder(photos, next)
    if (rows.length && !rows.some((photo) => photo.id === current.id)) onSelect(rows[0].id, false, false)
  }

  function mark(id: string, changes: Mark, shift = false, many = false) {
    if (info?.context && id === current.id) openInfo(current)
    const plan = planMark(items, marked, id, changes, many, advance, shift)
    if (!plan) {
      notify('请先选择一张当前显示的照片')
      return
    }
    const changed = onCommitMarks?.(plan.ids, plan.changes, plan.title)
    if (!onCommitMarks) onMark(id, plan.changes)
    if (plan.ids.length > 1) {
      notify(changed ? tr('已标记 {0} 张 · Ctrl+Z 撤销', changed) : '所选照片已是此标记')
    } else if (selected.length === 1 && advance !== shift) {
      if (plan.next) onSelect(plan.next, false, false)
      else notify('已到最后一张')
    }
  }

  function handleKey(e: KeyboardEvent) {
    const copyMany = (e.ctrlKey || e.metaKey) && e.shiftKey && e.code === 'Quote'
    if (e.altKey || e.defaultPrevented || ((e.ctrlKey || e.metaKey) && !copyMany)) return false
    const anchor = menuPhoto || current
    const changes = markFromKey(e, anchor)
    const target = e.target
    if (
      e.isComposing ||
      !root.current?.getClientRects().length ||
      (target instanceof HTMLElement &&
        (target.isContentEditable || target.matches('input:not([type=range]),textarea,select')))
    )
      return !!changes || copyMany
    if (e.key === 'F2' && !e.shiftKey && anchor.copyOf && (menuPhoto || inView)) {
      if (!e.repeat) {
        setPopup(null)
        setNaming(anchor.id)
      }
      return true
    }
    if (e.key.toLowerCase() === 'i' && !e.shiftKey) {
      if (document.querySelector('.isv-crop-controls')) return false
      if (!e.repeat) {
        setPopup(null)
        if (info && !menuPhoto) closeInfo()
        else if (menuPhoto || !gallery || inView) openInfo(anchor)
        else notify('请先选择一张当前显示的照片')
      }
      return true
    }
    if (copyMany) {
      if (e.repeat) return true
      setPopup(null)
      const ids = selectedCopies(items, marked, menuPhoto?.id)
      if (ids.length && onCopyMany) onCopyMany(ids)
      else notify('请先选中至少两张可见照片')
      return true
    }
    if (changes) {
      if (!e.repeat) {
        setPopup(null)
        mark(anchor.id, changes, e.shiftKey, !menuPhoto && batch)
      }
      return true
    }
    if (!gallery || !rail.current || popup || e.shiftKey || !items.length) return false
    if (e.key === '=' || e.key === '-' || e.code === 'NumpadAdd' || e.code === 'NumpadSubtract') {
      setSize((s) =>
        Math.max(148, Math.min(385, s + (e.key === '-' || e.code === 'NumpadSubtract' ? -24 : 24))),
      )
      return true
    }
    if (e.key === 'Enter') {
      if (!inView || (target instanceof HTMLButtonElement && !target.classList.contains('fs-photo')))
        return false
      onOpen(current.id)
      return true
    }
    if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) return false
    const columns = getComputedStyle(rail.current).gridTemplateColumns.split(' ').length
    const index = galleryStep(e.key, items.length, position, columns)
    if (index === undefined) return false
    if (index === position) windowed.reveal(index)
    onSelect(items[index].id, false, false)
    return true
  }

  useLayoutEffect(() => {
    if (!shortcuts) return
    shortcuts.current = handleKey
    return () => {
      shortcuts.current = null
    }
  })

  useLayoutEffect(() => {
    if (visibleIds) visibleIds.current = items.map((p) => p.id)
  }, [items, visibleIds])

  useLayoutEffect(() => {
    if (!folded) windowed.reveal(position)
  }, [current.id, gallery, folded, side, size, filter, sort, position])

  // One reflow handler for dock and rail. The selected item may already
  // be outside the mounted rows, so anchor by position, never by DOM lookup.
  const measure = useEffectEvent(() => {
    const width = root.current?.clientWidth
    if (!width) return
    setTight(width < 640)
    windowed.reveal(position)
  })
  useLayoutEffect(() => {
    setPopup(null)
    const host = root.current
    if (!host || folded) return
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(host)
    if (rail.current) observer.observe(rail.current)
    return () => observer.disconnect()
  }, [gallery, folded, side])

  useEffect(() => {
    if (!popup) return
    const close = () => setPopup(null)
    const outside = (e: Event) => {
      if (!(e.target as Element).closest('.fs-menu, .fs-options-toggle')) close()
    }
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        if (popup.kind === 'options') options.current?.focus({ preventScroll: true })
        close()
      }
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('focusin', outside)
    window.addEventListener('keydown', escape, true)
    window.addEventListener('blur', close)
    window.addEventListener('resize', close)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('focusin', outside)
      window.removeEventListener('keydown', escape, true)
      window.removeEventListener('blur', close)
      window.removeEventListener('resize', close)
    }
  }, [popup])

  function choose(id: string, ctrl: boolean, shift: boolean) {
    notify('')
    if (info?.context) openInfo(current)
    if (!shift) return onSelect(id, ctrl, false)
    // Select the range as displayed, even if the project is sorted or filtered.
    const start = items.findIndex((p) => p.id === current.id)
    const end = items.findIndex((p) => p.id === id)
    if (start < 0) return onSelect(id, false, false)
    const ids = items.slice(Math.min(start, end), Math.max(start, end) + 1).map((p) => p.id)
    onAll(ctrl ? [...new Set([...selected, ...ids])] : ids)
  }

  const foldControl = !gallery && onToggleCollapsed && (
    <FoldControl side={side} folded={folded} onToggle={onToggleCollapsed} />
  )
  const importButton = onImport && (
    <button
      type="button"
      className="fs-import"
      title={tr('导入照片')}
      aria-label={tr('导入照片')}
      aria-keyshortcuts="Control+O"
      onClick={onImport}
    >
      <Plus size={17} />
      {gallery && <span>{tr('导入照片')}</span>}
    </button>
  )
  const actions = (
    <>
      <FilmActions gallery={gallery} onGallery={onGallery} />
      {folded && importButton}
    </>
  )
  const favorite = batch ? picked.every(kept) : kept(current)
  const mixed = batch && !favorite && picked.some(kept)
  const heartTitle = favorite ? '取消收藏照片' : '收藏照片'
  const heart = (
    <button
      type="button"
      className="fs-heart"
      disabled={!inView}
      title={tr(heartTitle) + (batch ? tr(' · {0} 张', count) : '') + ' · P'}
      aria-label={tr(heartTitle)}
      aria-keyshortcuts="P"
      aria-pressed={mixed ? 'mixed' : favorite}
      onClick={(e) => mark(current.id, { favorite: !favorite }, e.shiftKey, batch)}
    >
      <Heart size={15} fill={favorite ? 'currentColor' : 'none'} />
    </button>
  )
  const viewButtons = !gallery && (
    <div className="fs-modes">
      {modes.map(([value, label, Icon]) => (
        <button
          type="button"
          key={value}
          title={tr('{0}视图', tr(label))}
          aria-label={tr('{0}视图', tr(label))}
          aria-pressed={mode === value}
          onClick={() => onMode(value)}
        >
          <Icon size={15} />
          <span>{tr(label)}</span>
        </button>
      ))}
    </div>
  )

  return (
    <div
      className={gallery ? 'fs-root fs-gallery' : 'fs-root fs-strip'}
      ref={root}
      data-side={gallery ? undefined : side}
      data-vertical={vertical}
      data-folded={folded}
      data-compact={compact}
    >
      {(vertical || folded) && (
        <DockHeader
          grip={grip}
          control={foldControl}
          modes={viewButtons}
          actions={actions}
          favorite={heart}
          folded={folded}
          vertical={vertical}
          filename={current.name}
          position={position}
          total={items.length}
          selected={selected.length}
          batch={batch ? count : 0}
          filter={filter}
          onClear={() => setFilter(defaults.filter)}
          onStep={(next) => choose(items[next].id, false, false)}
        />
      )}
      {vertical && !folded && actions}
      <div className="fs-controls" hidden={folded}>
        {!gallery && !vertical && !folded && grip}
        {!vertical && !folded && actions}
        <div className="fs-divider" />
        {!folded && importButton}
        {desktop && gallery && (
          <button className="fs-folder" title={tr('导入文件夹')} aria-label={tr('导入文件夹')} onClick={onFolder}>
            <FolderOpen size={15} />
            <span>{tr('导入文件夹')}</span>
          </button>
        )}
        {!folded && importButton && <div className="fs-divider" />}
        <button className="fs-cull" title={tr('智能挑图')} onClick={onCull}>
          <WandSparkles size={14} />
          <span>{tr('去挑图')}</span>
        </button>
        <Picker title="筛选" options={Object.keys(filters)} value={filter} onChange={setFilter} />
        <Picker
          title="排序"
          options={Object.keys(sorters)}
          value={sort}
          onChange={(sort) => setView({ ...view, sort })}
        />
        <button
          type="button"
          className="fs-all"
          title={tr(allTitle)}
          disabled={!items.length}
          onClick={toggleAll}
        >
          {all ? <SquareCheck size={14} /> : count > 1 ? <SquareMinus size={14} /> : <Square size={14} />}
          <span>{tr('全选')}</span>
        </button>
        {compact ? (
          !vertical &&
          selected.length > 1 && (
            <span className="fs-tight-selection" data-batch={batch}>
              {batch ? tr('批量 {0}', count) : tr('已选 {0}', selected.length)}
            </span>
          )
        ) : (
          <span
            className="fs-count"
            title={tr('共 {0} 张，当前显示 {1} 张，已选 {2} 张', photos.length, items.length, selected.length)}
          >
            {tr('已选')} <b>{selected.length}</b> / {photos.length}
            {filter !== defaults.filter && <span> {tr('· 显示')} {items.length}</span>}
          </span>
        )}
        <div className="fs-spacer" />
        {canBatch && !compact && (
          <label
            className="fs-picker fs-scope"
            title={tr('控制键盘与工具栏的标记范围。单张缩略图上的操作只改该照片。')}
            data-active={batch}
          >
            {batch ? tr('标记 {0} 张', count) : tr('标记本张')}
            <ChevronDown size={12} />
            <select
              aria-label={tr('标记范围')}
              value={batch ? 'selected' : 'current'}
              onChange={(e) => {
                setBulk(e.target.value === 'selected')
                e.currentTarget.blur()
              }}
            >
              <option value="current">{tr('仅标记当前照片')}</option>
              <option value="selected">{tr('标记选中可见的 {0} 张', count)}</option>
            </select>
          </label>
        )}
        <button
          className="fs-advance"
          aria-pressed={advance}
          aria-label={tr('标记后自动下一张')}
          title={
            tr('标记后自动下一张 · {0}{1}', (advance ? tr('已开') : tr('已关')), (selected.length > 1 ? tr('，多选时暂停') : tr('，按住 Shift 临时反转')))
          }
          onClick={toggleAutoAdvance}
        >
          <ArrowRightToLine size={15} />
          <span>{tr('自动下一张')}</span>
        </button>
        {!folded && heart}
        <label className="fs-picker fs-color" title={tr('色标 · 数字 6–9')}>
          <Tag size={14} style={{ color: colors[current.label ?? ''] }} />
          <select
            aria-label={tr('照片色标')}
            value="pick"
            disabled={!inView}
            onPointerDown={(e) => {
              colorShift.current = e.shiftKey
            }}
            onKeyDown={(e) => {
              colorShift.current = e.shiftKey
            }}
            onChange={(e) => {
              const label = e.currentTarget.value
              e.currentTarget.blur()
              mark(current.id, { label }, colorShift.current, batch)
              colorShift.current = false
            }}
          >
            <option value="pick" disabled>
              {tr('色标')}
            </option>
            {Object.keys(colors).map((label) => (
              <option key={label} value={label}>
                {tr('{0}色标', tr(label))}
              </option>
            ))}
            <option value="">{tr('清除色标')}</option>
          </select>
        </label>
        <button
          ref={options}
          className="fs-options-toggle"
          aria-label={tr('收藏与显示')}
          aria-haspopup="menu"
          aria-expanded={popup?.kind === 'options'}
          title={compact ? tr('更多 · 挑图、选择、收藏与缩略图显示') : tr('收藏与缩略图显示')}
          onClick={(e) =>
            setPopup(
              popup?.kind === 'options'
                ? null
                : {
                    kind: 'options',
                    rect: e.currentTarget.getBoundingClientRect(),
                  },
            )
          }
        >
          <Ellipsis size={16} />
        </button>
        <div className="fs-divider" />
        {gallery ? (
          <>
            <button
              type="button"
              aria-pressed={originals}
              onClick={() => setOriginals(!originals)}
              title={originals ? tr('显示编辑效果') : tr('查看原图')}
            >
              {originals ? <EyeOff size={15} /> : <Eye size={15} />}
              <span>{originals ? tr('原图') : tr('效果图')}</span>
            </button>
            <div className="fs-scale">
              <ZoomOut size={14} />
              <input
                type="range"
                min={148}
                max={385}
                aria-label={tr('图库缩略图大小')}
                value={size}
                style={{ backgroundSize: ((size - 148) * 100) / (385 - 148) + '% 100%' }}
                onChange={(e) => setSize(e.target.valueAsNumber)}
              />
              <ZoomIn size={14} />
            </div>
          </>
        ) : (
          !vertical && !folded && viewButtons
        )}
        {!vertical && !folded && foldControl}
      </div>
      <div
        className="fs-rail"
        hidden={folded}
        ref={rail}
        role="list"
        style={
          gallery ? { gridTemplateColumns: `repeat(auto-fill,minmax(min(100%,${size}px),1fr))` } : undefined
        }
        onScroll={(event) => {
          windowed.refresh()
          // Right-clicking a partly visible thumbnail may focus and scroll it
          // before contextmenu, but its scroll notification arrives later.
          const list = event.currentTarget
          if (popup && (menuScroll.current.x !== list.scrollLeft || menuScroll.current.y !== list.scrollTop))
            setPopup(null)
        }}
        onWheel={(e) => {
          if (!gallery && !vertical && Math.abs(e.deltaY) > Math.abs(e.deltaX))
            e.currentTarget.scrollLeft += e.deltaY * (e.deltaMode ? 18 : 1)
        }}
        onKeyDown={(event) => {
          if (
            event.defaultPrevented ||
            event.altKey ||
            event.ctrlKey ||
            event.metaKey ||
            event.shiftKey
          )
            return
          if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
            windowed.focus.current = items.length > 1
            return
          }
          if (!(grid && ['ArrowUp', 'ArrowDown'].includes(event.key)) && !['Home', 'End'].includes(event.key))
            return
          const list = event.currentTarget
          const columns = getComputedStyle(list).gridTemplateColumns.split(' ').length
          const next = galleryStep(event.key, items.length, position, columns)
          if (next === undefined) return
          event.preventDefault()
          windowed.focus.current = true
          if (next === position) windowed.reveal(next)
          choose(items[next].id, false, false)
        }}
      >
        {spacer(windowed.before)}
        {thumbnails.map(({ photo, changed }, offset) => {
          const active = current.id === photo.id
          const picked = marked.has(photo.id)
          return (
            <div
              className="fs-item"
              key={photo.id}
              ref={active ? windowed.active : undefined}
              role="listitem"
              aria-posinset={start + offset + 1}
              aria-setsize={items.length}
              data-current={active}
              data-selected={picked}
              onContextMenu={(e) => {
                e.preventDefault()
                setPopup({
                  kind: 'photo',
                  id: photo.id,
                  x: e.clientX,
                  y: e.clientY,
                })
              }}
            >
              <button
                type="button"
                className="fs-photo"
                aria-label={photo.name}
                title={photo.name + (gallery ? tr(' · 双击精修') : '')}
                aria-pressed={picked}
                onClick={(e) => choose(photo.id, e.ctrlKey || e.metaKey, e.shiftKey)}
                onDoubleClick={() => {
                  if (gallery) onOpen(photo.id)
                }}
              >
                <Thumbnail
                  thumb={photo.thumb}
                  edit={changed && !(gallery && originals) ? photo.edit : null}
                  gallery={gallery}
                />
                <span className="fs-badges">
                  {badges.raw && photo.raw && <i className="raw-label">RAW</i>}
                  {photo.label && (
                    <i
                      className="color-badge"
                      title={tr('{0}色标', tr(photo.label))}
                      style={{ background: colors[photo.label] }}
                    />
                  )}
                  {badges.copy && photo.copyOf && (
                    <i title={tr('虚拟副本')}>
                      <CopyPlus size={11} />
                    </i>
                  )}
                  {picked && !active && (
                    <i className="fs-chosen" title={tr('已选择')}>
                      <Check size={12} strokeWidth={3} />
                    </i>
                  )}
                  {badges.edited && changed && (
                    <i title={tr('已编辑')}>
                      <SlidersHorizontal size={11} />
                    </i>
                  )}
                  {badges.exported && photo.exported && (
                    <i title={tr('已导出')}>
                      <Download size={11} />
                    </i>
                  )}
                </span>
              </button>
              {gallery && (
                <div className="fs-caption">
                  <span title={photo.name}>{photo.name}</span>
                </div>
              )}
              <button
                type="button"
                className="fs-favorite"
                title={kept(photo) ? tr('取消收藏') : tr('收藏')}
                aria-pressed={kept(photo)}
                onClick={(e) => mark(photo.id, { favorite: !kept(photo) }, e.shiftKey)}
              >
                <Heart size={14} fill={kept(photo) ? 'currentColor' : 'none'} />
              </button>
            </div>
          )
        })}
        {spacer(windowed.after)}
        {!items.length && (
          <div className="fs-empty">
            {tr('没有符合条件的照片')}
            <button type="button" onClick={() => setFilter(defaults.filter)}>
              {tr('清除筛选')}
            </button>
          </div>
        )}
      </div>
      {vertical && !folded && viewButtons}
      {message && (
        <div className="fs-message" role="status">
          {tr(message)}
        </div>
      )}
      {renamed && (
        <RenameCopyDialog
          key={renamed.id}
          photo={renamed}
          photos={photos}
          rename={onRenameCopy}
          close={() => setNaming(undefined)}
        />
      )}
      {info && inspected && (
        <PhotoInfoPanel
          key={inspected.id + ':' + sourceRevision}
          host={info.host}
          photo={inspected}
          context={!!info.context}
          close={closeInfo}
        />
      )}
      {popup?.kind === 'options' && (
        <FilmMenu anchor={popup} name={tr('收藏与显示')} close={() => setPopup(null)}>
          <p>{batch ? tr('标记选中可见的 {0} 张', count) : inView ? tr('仅标记当前照片') : tr('请先选择可见照片')}</p>
          <FavoriteAction
            targets={batch ? picked : inView ? [current] : []}
            change={(patch, held) => mark(current.id, patch, held, batch)}
          />
          <InfoAction open={() => openInfo(current)} disabled={gallery && !inView} />
          {inView && (
            <ColorChoices
              photo={current}
              batch={batch}
              mark={(id, changes, shift) => mark(id, changes, shift, batch)}
            />
          )}
          {compact && (
            <>
              <p>{tr('选片')}</p>
              <button type="button" role="menuitem" onClick={onCull}>
                <WandSparkles size={15} />
                {tr('去挑图')}
              </button>
              <button type="button" role="menuitem" disabled={!items.length} onClick={toggleAll}>
                <SquareCheck size={15} />
                {tr(allTitle)}
              </button>
              {canBatch && (
                <button
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={batch}
                  onClick={() => setBulk(!batch)}
                >
                  <Check size={15} />
                  {tr('批量标记选中 {0} 张', count)}
                </button>
              )}
              <button
                type="button"
                role="menuitemcheckbox"
                aria-checked={advance}
                onClick={toggleAutoAdvance}
              >
                <Check size={15} />
                {tr('标记后自动下一张')}
              </button>
            </>
          )}
          <BadgeChoices
            options={badges}
            toggle={(key) => {
              const next = { ...badges, [key]: !badges[key] }
              setBadges(next)
              persist(badgeKey, JSON.stringify(next))
            }}
          />
        </FilmMenu>
      )}
      {popup?.kind === 'photo' && menuPhoto && (
        <FilmMenu anchor={popup} name={menuPhoto.name} close={() => setPopup(null)}>
          <button type="button" role="menuitem" onClick={() => onOpen(menuPhoto.id)}>
            <Scan size={15} />
            {tr('打开精修')}
          </button>
          <InfoAction open={() => openInfo(menuPhoto)} />
          <button type="button" role="menuitem" onClick={() => onRef(menuPhoto.id)}>
            <ImagePlus size={15} />
            {tr('设为参考图')}
          </button>
          <button type="button" role="menuitem" onClick={() => onCopy(menuPhoto.id)}>
            <CopyPlus size={15} />
            {tr('创建虚拟副本')}
          </button>
          {menuPhoto.copyOf && (
            <button
              type="button"
              role="menuitem"
              aria-keyshortcuts="F2"
              onClick={() => setNaming(menuPhoto.id)}
            >
              <Pencil size={15} />
              {tr('重命名副本')}
              <kbd aria-hidden="true">F2</kbd>
            </button>
          )}
          {onCopyMany && contextBatch.length > 1 && (
            <button
              type="button"
              role="menuitem"
              onClick={() => onCopyMany(contextBatch)}
              title={tr('仅复制选中且可见的照片 Ctrl+Shift+\'')}
            >
              <CopyPlus size={15} />
              {tr('批量创建副本（{0} 张）', contextBatch.length)}
            </button>
          )}
          {desktop && menuPhoto.sample === undefined && (
            <button type="button" role="menuitem" onClick={() => desktop!.revealPhoto(menuPhoto.id)}>
              <FolderOpen size={15} />
              {tr('在文件夹中显示')}
            </button>
          )}
          <FavoriteAction targets={[menuPhoto]} change={(patch, held) => mark(menuPhoto.id, patch, held)} />
          <ColorChoices photo={menuPhoto} mark={mark} />
          <button
            type="button"
            role="menuitem"
            onClick={() => onRemove(contextBatch.length ? contextBatch : [menuPhoto.id])}
          >
            <Trash2 size={15} />
            {contextBatch.length ? tr('移出项目（{0} 张）', contextBatch.length) : tr('移出项目')}
          </button>
        </FilmMenu>
      )}
    </div>
  )
}
