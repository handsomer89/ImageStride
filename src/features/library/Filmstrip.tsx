import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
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
  Flag,
  FlagOff,
  ImagePlus,
  ListFilter,
  PanelsLeftBottom,
  Plus,
  Scan,
  SlidersHorizontal,
  Square,
  SquareCheck,
  Star,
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
import { modified, type Edit, type Photo } from '../../core/model'
import { canvas, cropCanvas, read, renderPixels } from '../../engine/render'
import { paintWhenReady, renderLayers } from '../../engine/layers'
import { desktop } from '../../platform/desktop'
import {
  colors,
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
import { BadgeChoices, FilmMenu, FlagChoices, InfoAction, type FilmPopup } from './FilmMenu'
import PhotoInfoPanel from './PhotoInfoPanel'
import RenameCopyDialog from './RenameCopyDialog'
import './filmstrip.css'
import './library.css'

type Mode = 'single' | 'compare' | 'reference'
type Rate = (id: string, changes: Mark, shift?: boolean) => void
type Props = {
  photos: Photo[]
  sourceRevision?: number
  current: Photo
  selected: string[]
  onSelect: (id: string, ctrl: boolean, shift: boolean) => void
  onOpen: (id: string) => void
  onImport: () => void
  onMark: (id: string, changes: Mark) => void
  onCommitMarks?: (ids: string[], changes: Mark, title: string) => number
  shortcuts?: { current: ((event: KeyboardEvent) => boolean) | null }
  projectId?: string
  mode: Mode
  onMode: (mode: Mode) => void
  gallery: boolean
  onAll: (ids: string[]) => void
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

// Thumbnails start from a small local JPEG or PNG. Reuse the export operations, never
// re-open the original file when a rating, selection or adjustment changes.
export const Thumbnail = memo(function Thumbnail({
  thumb,
  edit,
  gallery,
}: {
  thumb: string
  edit: Edit | null
  gallery: boolean
}) {
  const image = useRef<HTMLImageElement>(null)
  const target = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const img = image.current
    const out = target.current
    if (!img || !out || !edit) return
    const draw = () => {
      const turn = edit.rotation % 2
      const scale = Math.min(1, (gallery ? 340 : 172) / Math.max(img.naturalWidth, img.naturalHeight))
      const w = Math.round(img.naturalWidth * scale)
      const h = Math.round(img.naturalHeight * scale)
      const buffer = canvas(turn ? h : w, turn ? w : h)
      const ctx = buffer.getContext('2d', { willReadFrequently: true })!
      ctx.translate(buffer.width / 2, buffer.height / 2)
      ctx.scale(edit.mirror ? -1 : 1, 1)
      ctx.rotate((edit.rotation * Math.PI) / 2)
      ctx.drawImage(img, -w / 2, -h / 2, w, h)
      ctx.putImageData(renderPixels(read(buffer), edit), 0, 0)
      const result = cropCanvas(buffer, edit)
      if (edit.layers?.length) renderLayers(result, edit.layers, edit.crop)
      out.width = result.width
      out.height = result.height
      out.getContext('2d')!.drawImage(result, 0, 0)
    }
    let cancel: (() => void) | undefined
    const ready = () => {
      cancel?.()
      cancel = paintWhenReady(edit.layers, draw)
    }
    if (img.complete && img.naturalWidth) ready()
    else img.addEventListener('load', ready)
    return () => {
      img.removeEventListener('load', ready)
      cancel?.()
    }
  }, [thumb, edit, gallery])
  return (
    <>
      <img
        ref={image}
        src={thumb}
        alt=""
        loading={edit ? 'eager' : 'lazy'}
        draggable={false}
        hidden={!!edit}
      />
      {edit && <canvas ref={target} />}
    </>
  )
})

function Rating({
  photo,
  mark,
  batch,
  disabled,
}: {
  photo: Photo
  mark: Rate
  batch?: boolean
  disabled?: boolean
}) {
  return (
    <div className="fs-rating">
      {[1, 2, 3, 4, 5].map((n) => (
        <button
          type="button"
          key={n}
          aria-pressed={n <= photo.stars}
          disabled={disabled}
          title={!batch && photo.stars === n ? '清除评分' : n + ' 星'}
          onClick={(e) => mark(photo.id, { stars: !batch && n === photo.stars ? 0 : n }, e.shiftKey)}
        >
          <Star size={14} fill={n <= photo.stars ? 'currentColor' : 'none'} />
        </button>
      ))}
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
    <label className="fs-picker" data-active={active} title={title + ' · ' + value}>
      <Icon size={15} />
      <span>{active ? value : title}</span>
      <ChevronDown size={12} />
      <select
        value={value}
        aria-label={title}
        onChange={(e) => {
          onChange(e.currentTarget.value)
          e.currentTarget.blur()
        }}
      >
        {options.map((o) => (
          <option key={o}>{o}</option>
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
  mode,
  onMode,
  gallery,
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
  const projectKey = projectId && 'ImageStride.FilmView.v1.' + projectId
  const [view, setView] = useState(() => parseView(projectKey ? preference(projectKey) : null))
  const { filter, sort } = view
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
  const rail = useRef<HTMLDivElement>(null)
  const menuScroll = useRef({ x: 0, y: 0 })
  useLayoutEffect(() => {
    const list = rail.current
    if (popup && list) menuScroll.current = { x: list.scrollLeft, y: list.scrollTop }
  }, [popup])
  const activeItem = useRef<HTMLDivElement>(null)
  const items = useMemo(() => displayOrder(photos, view), [photos, view])
  const marked = new Set(selected)
  const picked = items.filter((p) => marked.has(p.id))
  const count = picked.length
  const position = items.findIndex((photo) => photo.id === current.id)
  const inView = position >= 0
  const canBatch = inView && count > 1 && !!onCommitMarks
  const batch = bulk && canBatch
  const scope = JSON.stringify([filter, sort, gallery, current.id, selected, picked.map((p) => p.id)])
  const all = items.length > 0 && items.length === count && count === selected.length
  const menuPhoto = popup?.kind === 'photo' ? items.find((p) => p.id === popup.id) : undefined
  const contextBatch = menuPhoto ? selectedCopies(items, marked, menuPhoto.id) : []
  const inspected = info?.context ? items.find((p) => p.id === info.context) : current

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
      notify(changed ? '已标记 ' + changed + ' 张 · Ctrl+Z 撤销' : '所选照片已是此标记')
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
    activeItem.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [current.id, gallery, filter, sort, position])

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

  return (
    <div className={gallery ? 'fs-root fs-gallery' : 'fs-root fs-strip'} ref={root}>
      <div className="fs-controls">
        <button type="button" className="fs-import" title="导入照片" onClick={onImport}>
          <Plus size={17} />
          {gallery && <span>导入照片</span>}
        </button>
        <div className="fs-divider" />
        {desktop && gallery && (
          <button className="fs-folder" title="导入文件夹" onClick={onFolder}>
            <FolderOpen size={15} />
            <span>导入文件夹</span>
          </button>
        )}
        <button title="智能挑图" onClick={onCull}>
          <WandSparkles size={14} />
          <span>去挑图</span>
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
          title={all ? '取消全选' : '全选当前显示的照片'}
          disabled={!items.length}
          onClick={() => onAll(all ? [] : items.map((p) => p.id))}
        >
          {all ? <SquareCheck size={14} /> : count > 1 ? <SquareMinus size={14} /> : <Square size={14} />}
          <span>全选</span>
        </button>
        <span
          className="fs-count"
          title={`共 ${photos.length} 张，当前显示 ${items.length} 张，已选 ${selected.length} 张`}
        >
          已选 <b>{selected.length}</b> / {photos.length}
          {filter !== '全部照片' && <> · 显示 {items.length}</>}
        </span>
        <div className="fs-spacer" />
        {canBatch && (
          <label
            className="fs-picker fs-scope"
            title="控制键盘与工具栏的标记范围。单张缩略图上的操作只改该照片。"
            data-active={batch}
          >
            {batch ? '批量 ' + count + ' 张' : '仅当前'}
            <ChevronDown size={12} />
            <select
              aria-label="标记范围"
              value={batch ? 'selected' : 'current'}
              onChange={(e) => {
                setBulk(e.target.value === 'selected')
                e.currentTarget.blur()
              }}
            >
              <option value="current">仅标记当前照片</option>
              <option value="selected">标记选中可见的 {count} 张</option>
            </select>
          </label>
        )}
        <button
          className="fs-advance"
          aria-pressed={advance}
          aria-label="标记后自动下一张"
          title={
            '标记后自动下一张 · ' +
            (advance ? '已开' : '已关') +
            (selected.length > 1 ? '，多选时暂停' : '，按住 Shift 临时反转')
          }
          onClick={() => {
            toggleAdvance(!advance)
            persist(autoKey, advance ? '0' : '1')
          }}
        >
          <ArrowRightToLine size={15} />
          <span>自动下一张</span>
        </button>
        <div className="fs-marks">
          <button
            type="button"
            disabled={!inView}
            title={(batch ? picked.every(kept) : kept(current)) ? '取消留用 P' : '留用旗标 P'}
            aria-pressed={batch && picked.some((p) => kept(p) !== kept(current)) ? 'mixed' : kept(current)}
            onClick={(e) => mark(current.id, { flag: !kept(current) }, e.shiftKey, batch)}
          >
            <Flag size={14} fill={kept(current) ? 'currentColor' : 'none'} />
          </button>
          <Rating
            photo={current}
            mark={(id, changes, held) => mark(id, changes, held, batch)}
            batch={batch}
            disabled={!inView}
          />
          <label className="fs-picker fs-color" title="色标 · 数字 6–9">
            <Tag size={14} style={{ color: colors[current.label ?? ''] }} />
            <select
              aria-label="照片色标"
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
                色标
              </option>
              {Object.keys(colors).map((label) => (
                <option key={label} value={label}>
                  {label}色标
                </option>
              ))}
              <option value="">清除色标</option>
            </select>
          </label>
        </div>
        <button
          ref={options}
          className="fs-options-toggle"
          aria-label="旗标与显示"
          aria-haspopup="menu"
          aria-expanded={popup?.kind === 'options'}
          title="留用、排除与缩略图显示"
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
              title={originals ? '显示编辑效果' : '查看原图'}
            >
              {originals ? <EyeOff size={15} /> : <Eye size={15} />}
              <span>{originals ? '原图' : '效果图'}</span>
            </button>
            <div className="fs-scale">
              <ZoomOut size={14} />
              <input
                type="range"
                min={148}
                max={385}
                aria-label="图库缩略图大小"
                value={size}
                style={{ backgroundSize: ((size - 148) * 100) / (385 - 148) + '% 100%' }}
                onChange={(e) => setSize(e.target.valueAsNumber)}
              />
              <ZoomIn size={14} />
            </div>
          </>
        ) : (
          <div className="fs-modes">
            {modes.map(([value, label, Icon]) => (
              <button
                type="button"
                key={value}
                title={label + '视图'}
                aria-label={label + '视图'}
                aria-pressed={mode === value}
                onClick={() => onMode(value)}
              >
                <Icon size={15} />
                <span>{label}</span>
              </button>
            ))}
          </div>
        )}
      </div>
      <div
        className="fs-rail"
        ref={rail}
        style={
          gallery ? { gridTemplateColumns: `repeat(auto-fill,minmax(min(100%,${size}px),1fr))` } : undefined
        }
        onScroll={(event) => {
          // Right-clicking a partly visible thumbnail may focus and scroll it
          // before contextmenu, but its scroll notification arrives later.
          const list = event.currentTarget
          if (popup && (menuScroll.current.x !== list.scrollLeft || menuScroll.current.y !== list.scrollTop))
            setPopup(null)
        }}
        onWheel={(e) => {
          if (!gallery && rail.current && Math.abs(e.deltaY) > Math.abs(e.deltaX))
            rail.current.scrollLeft += e.deltaY * (e.deltaMode ? 18 : 1)
        }}
      >
        {items.map((photo) => {
          const active = current.id === photo.id
          const picked = marked.has(photo.id)
          const changed = modified(photo.edit)
          return (
            <div
              className="fs-item"
              key={photo.id}
              ref={active ? activeItem : undefined}
              data-current={active}
              data-selected={picked}
              data-rejected={!!photo.rejected}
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
                title={photo.name + (gallery ? ' · 双击精修' : '')}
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
                      title={photo.label + '色标'}
                      style={{ background: colors[photo.label] }}
                    />
                  )}
                  {badges.copy && photo.copyOf && (
                    <i title="虚拟副本">
                      <CopyPlus size={11} />
                    </i>
                  )}
                  {picked && !active && (
                    <i className="fs-chosen" title="已选择">
                      <Check size={12} strokeWidth={3} />
                    </i>
                  )}
                  {badges.edited && changed && (
                    <i title="已编辑">
                      <SlidersHorizontal size={11} />
                    </i>
                  )}
                  {badges.exported && photo.exported && (
                    <i title="已导出">
                      <Download size={11} />
                    </i>
                  )}
                </span>
                {!gallery && photo.stars > 0 && (
                  <span className="fs-stars">
                    {Array.from({ length: photo.stars }, (_, i) => (
                      <Star key={i} size={10} fill="currentColor" />
                    ))}
                  </span>
                )}
              </button>
              {gallery && (
                <div className="fs-caption">
                  <span title={photo.name}>{photo.name}</span>
                  <Rating photo={photo} mark={mark} />
                </div>
              )}
              <button
                type="button"
                className="fs-flag"
                title={photo.rejected ? '取消排除' : photo.flag ? '取消留用' : '留用旗标'}
                aria-pressed={!!photo.rejected || photo.flag}
                onClick={(e) =>
                  mark(photo.id, photo.rejected ? { rejected: false } : { flag: !photo.flag }, e.shiftKey)
                }
              >
                {photo.rejected ? (
                  <FlagOff size={12} />
                ) : (
                  <Flag size={12} fill={photo.flag ? 'currentColor' : 'none'} />
                )}
              </button>
            </div>
          )
        })}
        {!items.length && (
          <div className="fs-empty">
            没有符合条件的照片
            <button type="button" onClick={() => setFilter('全部照片')}>
              清除筛选
            </button>
          </div>
        )}
      </div>
      {message && (
        <div className="fs-message" role="status">
          {message}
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
        <FilmMenu anchor={popup} name="旗标与显示" close={() => setPopup(null)}>
          <p>{batch ? '标记选中可见的 ' + count + ' 张' : inView ? '仅标记当前照片' : '请先选择可见照片'}</p>
          <FlagChoices
            targets={batch ? picked : inView ? [current] : []}
            change={(patch, held) => mark(current.id, patch, held, batch)}
            clear
          />
          <InfoAction open={() => openInfo(current)} disabled={gallery && !inView} />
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
            打开精修
          </button>
          <InfoAction open={() => openInfo(menuPhoto)} />
          <button type="button" role="menuitem" onClick={() => onRef(menuPhoto.id)}>
            <ImagePlus size={15} />
            设为参考图
          </button>
          <button type="button" role="menuitem" onClick={() => onCopy(menuPhoto.id)}>
            <CopyPlus size={15} />
            创建虚拟副本
          </button>
          {menuPhoto.copyOf && (
            <button
              type="button"
              role="menuitem"
              aria-keyshortcuts="F2"
              onClick={() => setNaming(menuPhoto.id)}
            >
              <Pencil size={15} />
              重命名副本
              <kbd aria-hidden="true">F2</kbd>
            </button>
          )}
          {onCopyMany && contextBatch.length > 1 && (
            <button
              type="button"
              role="menuitem"
              onClick={() => onCopyMany(contextBatch)}
              title="仅复制选中且可见的照片 Ctrl+Shift+'"
            >
              <CopyPlus size={15} />
              批量创建副本（{contextBatch.length} 张）
            </button>
          )}
          {desktop && menuPhoto.sample === undefined && (
            <button type="button" role="menuitem" onClick={() => desktop!.revealPhoto(menuPhoto.id)}>
              <FolderOpen size={15} />
              在文件夹中显示
            </button>
          )}
          <FlagChoices targets={[menuPhoto]} change={(patch, held) => mark(menuPhoto.id, patch, held)} />
          <div className="fs-menu-score">
            评分
            <Rating photo={menuPhoto} mark={mark} />
          </div>
          <div className="fs-menu-score colors">
            色标
            {Object.entries(colors).map(([label, color]) => (
              <button
                key={label}
                title={label + '色标'}
                aria-pressed={menuPhoto.label === label}
                style={{ background: color }}
                onClick={(e) =>
                  mark(menuPhoto.id, { label: menuPhoto.label === label ? '' : label }, e.shiftKey)
                }
              />
            ))}
            <button title="清除色标" onClick={(e) => mark(menuPhoto.id, { label: '' }, e.shiftKey)}>
              ×
            </button>
          </div>
          <button
            type="button"
            role="menuitem"
            onClick={() => onRemove(contextBatch.length ? contextBatch : [menuPhoto.id])}
          >
            <Trash2 size={15} />
            {contextBatch.length ? '移出项目（' + contextBatch.length + ' 张）' : '移出项目'}
          </button>
        </FilmMenu>
      )}
    </div>
  )
}
