import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  ArrowDownWideNarrow,
  Check,
  ChevronDown,
  Columns2,
  Download,
  Eye,
  EyeOff,
  Flag,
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
} from 'lucide-react'
import { modified, type Edit, type Photo } from '../../core/model'
import { canvas, cropCanvas, read, renderPixels } from '../../engine/render'
import { renderLayers } from '../../engine/layers'
import { desktop } from '../../platform/desktop'
import './filmstrip.css'

type Mode = 'single' | 'compare' | 'reference'
type Props = {
  photos: Photo[]
  current: Photo
  selected: string[]
  onSelect: (id: string, ctrl: boolean, shift: boolean) => void
  onOpen: (id: string) => void
  onImport: () => void
  onMark: (id: string, changes: Partial<Pick<Photo, 'flag' | 'stars' | 'label'>>) => void
  mode: Mode
  onMode: (mode: Mode) => void
  gallery: boolean
  onAll: (ids: string[]) => void
  onRef: (id: string) => void
  onRemove: (ids: string[]) => void
  onCull: () => void
  onCopy: (id: string) => void
  onFolder: () => void
  visibleIds?: { current: string[] }
}

const modes = [
  ['single', '单图', Square],
  ['compare', '对比', Columns2],
  ['reference', '参考', PanelsLeftBottom],
] as const

const colors: Record<string, string> = {
  红: '#ed7675',
  黄: '#ffc954',
  绿: '#87c480',
  蓝: '#79acff',
  紫: '#b58ddd',
}
const filters: Record<string, (p: Photo) => boolean> = {
  全部照片: () => true,
  RAW: (p) => !!p.raw,
  虚拟副本: (p) => !!p.copyOf,
  ...Object.fromEntries(
    Object.keys(colors).map((label) => [label + '色标', (p: Photo) => p.label === label]),
  ),
  已标旗: (p) => p.flag,
  有星级: (p) => p.stars > 0,
  三星及以上: (p) => p.stars >= 3,
  四星及以上: (p) => p.stars >= 4,
  五星: (p) => p.stars === 5,
  已编辑: (p) => modified(p.edit),
  未编辑: (p) => !modified(p.edit),
  已导出: (p) => p.exported,
  未导出: (p) => !p.exported,
}
const names = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' })
const sorters: Record<string, (a: Photo, b: Photo) => number> = {
  导入顺序: () => 0,
  文件名升序: (a, b) => names.compare(a.name, b.name),
  文件名降序: (a, b) => names.compare(b.name, a.name),
  星级从高到低: (a, b) => b.stars - a.stars,
  星级从低到高: (a, b) => a.stars - b.stars,
}

// Thumbnails start from a small local JPEG. Reuse the export operations, never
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
      if (edit.layers?.length) renderLayers(result, edit.layers)
      out.width = result.width
      out.height = result.height
      out.getContext('2d')!.drawImage(result, 0, 0)
    }
    if (img.complete && img.naturalWidth) draw()
    else img.addEventListener('load', draw)
    return () => img.removeEventListener('load', draw)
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

function Rating({ photo, mark }: { photo: Photo; mark: Props['onMark'] }) {
  return (
    <div className="fs-rating">
      {[1, 2, 3, 4, 5].map((n) => (
        <button
          type="button"
          key={n}
          aria-pressed={n <= photo.stars}
          title={photo.stars === n ? '清除评分' : n + ' 星'}
          onClick={() => mark(photo.id, { stars: n === photo.stars ? 0 : n })}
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

export default function Filmstrip({
  photos,
  current,
  selected,
  onSelect,
  onOpen,
  onImport,
  onMark,
  mode,
  onMode,
  gallery,
  onAll,
  onRef,
  visibleIds,
  onRemove,
  onCull,
  onCopy,
  onFolder,
}: Props) {
  const [filter, setFilter] = useState('全部照片')
  const [sort, setSort] = useState('导入顺序')
  const [size, setSize] = useState(225)
  const [originals, setOriginals] = useState(false)
  const [popup, setPopup] = useState<{ id: string; x: number; y: number } | null>(null)
  const rail = useRef<HTMLDivElement>(null)
  const activeItem = useRef<HTMLDivElement>(null)
  const items = useMemo(() => {
    const list = photos.filter(filters[filter])
    return sort === '导入顺序' ? list : list.sort(sorters[sort])
  }, [photos, filter, sort])
  const marked = new Set(selected)
  const count = items.filter((p) => marked.has(p.id)).length
  const all = items.length > 0 && items.length === count && count === selected.length
  const menuPhoto = popup && items.find((p) => p.id === popup.id)

  useLayoutEffect(() => {
    if (visibleIds) visibleIds.current = items.map((p) => p.id)
  }, [items, visibleIds])

  useLayoutEffect(() => {
    activeItem.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [current.id, gallery, filter, sort])

  useEffect(() => {
    if (!popup) return
    const close = () => setPopup(null)
    const outside = (e: PointerEvent) => {
      if (!(e.target as Element).closest('.fs-menu')) close()
    }
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        close()
      }
    }
    document.addEventListener('pointerdown', outside)
    window.addEventListener('keydown', escape, true)
    window.addEventListener('blur', close)
    window.addEventListener('resize', close)
    return () => {
      document.removeEventListener('pointerdown', outside)
      window.removeEventListener('keydown', escape, true)
      window.removeEventListener('blur', close)
      window.removeEventListener('resize', close)
    }
  }, [popup])

  function choose(id: string, ctrl: boolean, shift: boolean) {
    if (!shift) return onSelect(id, ctrl, false)
    // Select the range as displayed, even if the project is sorted or filtered.
    const start = items.findIndex((p) => p.id === current.id)
    const end = items.findIndex((p) => p.id === id)
    if (start < 0) return onSelect(id, false, false)
    const ids = items.slice(Math.min(start, end), Math.max(start, end) + 1).map((p) => p.id)
    onAll(ctrl ? [...new Set([...selected, ...ids])] : ids)
  }

  return (
    <div className={gallery ? 'fs-root fs-gallery' : 'fs-root fs-strip'}>
      <div className="fs-controls">
        <button type="button" className="fs-import" title="导入照片" onClick={onImport}>
          <Plus size={17} />
          {gallery && '导入照片'}
        </button>
        <div className="fs-divider" />
        {desktop && gallery && (
          <button title="导入文件夹" onClick={onFolder}>
            <FolderOpen size={15} />
            导入文件夹
          </button>
        )}
        <button title="智能挑图" onClick={onCull}>
          <WandSparkles size={14} />
          <span>去挑图</span>
        </button>
        <Picker title="筛选" options={Object.keys(filters)} value={filter} onChange={setFilter} />
        <Picker title="排序" options={Object.keys(sorters)} value={sort} onChange={setSort} />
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
        <div className="fs-marks">
          <button
            type="button"
            title={current.flag ? '取消旗标' : '标记旗标'}
            aria-pressed={current.flag}
            onClick={() => onMark(current.id, { flag: !current.flag })}
          >
            <Flag size={14} fill={current.flag ? 'currentColor' : 'none'} />
          </button>
          <Rating photo={current} mark={onMark} />
          <div className="fs-divider" />
        </div>
        {gallery ? (
          <>
            <button
              type="button"
              aria-pressed={originals}
              onClick={() => setOriginals(!originals)}
              title={originals ? '显示编辑效果' : '查看原图'}
            >
              {originals ? <EyeOff size={15} /> : <Eye size={15} />}
              {originals ? '原图' : '效果图'}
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
        onScroll={() => {
          if (popup) setPopup(null)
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
              onContextMenu={(e) => {
                e.preventDefault()
                setPopup({
                  id: photo.id,
                  x: Math.min(e.clientX, innerWidth - 188),
                  y: Math.min(e.clientY, innerHeight - 305),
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
                  {photo.raw && <i className="raw-label">RAW</i>}
                  {photo.label && (
                    <i
                      className="color-badge"
                      title={photo.label + '色标'}
                      style={{ background: colors[photo.label] }}
                    />
                  )}
                  {photo.copyOf && (
                    <i title="虚拟副本">
                      <CopyPlus size={11} />
                    </i>
                  )}
                  {picked && !active && (
                    <i className="fs-chosen" title="已选择">
                      <Check size={12} strokeWidth={3} />
                    </i>
                  )}
                  {changed && (
                    <i title="已编辑">
                      <SlidersHorizontal size={11} />
                    </i>
                  )}
                  {photo.exported && (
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
                  <Rating photo={photo} mark={onMark} />
                </div>
              )}
              <button
                type="button"
                className="fs-flag"
                title={photo.flag ? '取消旗标' : '标记旗标'}
                aria-pressed={photo.flag}
                onClick={() => onMark(photo.id, { flag: !photo.flag })}
              >
                <Flag size={12} fill={photo.flag ? 'currentColor' : 'none'} />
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
      {popup &&
        menuPhoto &&
        createPortal(
          <div
            className="fs-menu"
            role="menu"
            aria-label={menuPhoto.name}
            style={{ left: popup.x, top: popup.y }}
            onClick={() => setPopup(null)}
          >
            <button type="button" role="menuitem" onClick={() => onOpen(menuPhoto.id)}>
              <Scan size={15} />
              打开精修
            </button>
            <button type="button" role="menuitem" onClick={() => onRef(menuPhoto.id)}>
              <ImagePlus size={15} />
              设为参考图
            </button>
            <button type="button" role="menuitem" onClick={() => onCopy(menuPhoto.id)}>
              <CopyPlus size={15} />
              创建虚拟副本
            </button>
            {desktop && menuPhoto.sample === undefined && (
              <button type="button" role="menuitem" onClick={() => desktop!.revealPhoto(menuPhoto.id)}>
                <FolderOpen size={15} />
                在文件夹中显示
              </button>
            )}
            <button
              type="button"
              role="menuitem"
              onClick={() => onMark(menuPhoto.id, { flag: !menuPhoto.flag })}
            >
              <Flag size={15} />
              {menuPhoto.flag ? '取消旗标' : '标记旗标'}
            </button>
            <div className="fs-menu-score">
              评分
              <Rating photo={menuPhoto} mark={onMark} />
            </div>
            <div className="fs-menu-score colors">
              色标
              {Object.entries(colors).map(([label, color]) => (
                <button
                  key={label}
                  title={label + '色标'}
                  aria-pressed={menuPhoto.label === label}
                  style={{ background: color }}
                  onClick={() => onMark(menuPhoto.id, { label: menuPhoto.label === label ? '' : label })}
                />
              ))}
              <button title="清除色标" onClick={() => onMark(menuPhoto.id, { label: '' })}>
                ×
              </button>
            </div>
            <button
              type="button"
              role="menuitem"
              onClick={() => onRemove(selected.includes(menuPhoto.id) ? selected : [menuPhoto.id])}
            >
              <Trash2 size={15} />
              移出项目
            </button>
          </div>,
          document.body,
        )}
    </div>
  )
}
