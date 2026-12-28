import { tr } from '../../i18n/index'
import type { ReactNode } from 'react'
import {
  ArrowLeft,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  FilterX,
  Grid2X2,
} from 'lucide-react'
import type { FilmEdge } from '../workspace/layout'

export type FilmActionsProps = {
  gallery: boolean
  onGallery: () => void
}

export function FilmActions({ gallery, onGallery }: FilmActionsProps) {
  const label = gallery ? '返回修图' : '图库'
  const Icon = gallery ? ArrowLeft : Grid2X2
  return (
    <div className="fs-actions">
      <button
        type="button"
        className="fs-gallery-button"
        title={tr(label)}
        aria-label={tr(label)}
        onClick={onGallery}
      >
        <Icon size={15} />
        <span>{tr(label)}</span>
      </button>
    </div>
  )
}

const arrows = {
  top: [ChevronUp, ChevronDown],
  bottom: [ChevronDown, ChevronUp],
  left: [ChevronLeft, ChevronRight],
  right: [ChevronRight, ChevronLeft],
} as const

export function FoldControl({
  side,
  folded,
  onToggle,
}: {
  side: FilmEdge
  folded: boolean
  onToggle: () => void
}) {
  const Icon = arrows[side][folded ? 1 : 0]
  const label = folded ? '展开胶片条' : '收起胶片条'
  return (
    <button
      type="button"
      className="fs-fold"
      title={tr(label)}
      aria-label={tr(label)}
      aria-expanded={!folded}
      onClick={onToggle}
    >
      <Icon size={16} />
    </button>
  )
}

type HeaderProps = {
  grip?: ReactNode
  control?: ReactNode
  modes?: ReactNode
  actions: ReactNode
  favorite: ReactNode
  folded: boolean
  vertical: boolean
  position: number
  total: number
  selected: number
  filename: string
  filter: string
  batch: number
  onClear: () => void
  onStep: (next: number) => void
}

export function DockHeader({
  grip,
  control,
  modes,
  actions,
  favorite,
  folded,
  vertical,
  position,
  total,
  selected,
  filename,
  filter,
  batch,
  onClear,
  onStep,
}: HeaderProps) {
  const selection = batch ? tr('批量 {0} 张', batch) : tr('已选 {0} 张', selected)
  const index = position < 0 ? '–' : String(position + 1)
  const description = [filename, index + ' / ' + total, selection, tr(filter)].join(' · ')
  const filtered = filter !== '全部照片'
  const Previous = vertical ? ChevronUp : ChevronLeft
  const Next = vertical ? ChevronDown : ChevronRight
  const step = (delta: number) => (position < 0 ? 0 : (position + delta + total) % total)
  const disabled = !total || (total === 1 && position === 0)
  return (
    <div className="fs-dock-heading">
      {grip}
      {folded && vertical && control}
      {folded && actions}
      {folded && (
        <button
          type="button"
          disabled={disabled}
          title={tr('上一张')}
          aria-label={tr('上一张')}
          onClick={() => onStep(step(-1))}
        >
          <Previous size={15} />
        </button>
      )}
      <span className="fs-position" title={description} aria-label={description} data-batch={!!batch}>
        {!folded && selected > 1 ? (
          selection
        ) : (
          <>
            <b>{index}</b>
            <span>/</span>
            {total}
          </>
        )}
      </span>
      {folded && (
        <>
          <button
            type="button"
            disabled={disabled}
            title={tr('下一张')}
            aria-label={tr('下一张')}
            onClick={() => onStep(step(1))}
          >
            <Next size={15} />
          </button>
          {filtered && (
            <button
              type="button"
              className="fs-clear"
              aria-label={tr('清除筛选')}
              title={tr('清除筛选 · {0}', tr(filter))}
              onClick={onClear}
            >
              <FilterX size={14} />
            </button>
          )}
          <span className="fs-current-name" title={description}>
            {filename}
          </span>
          {selected > 1 && (
            <span className="fs-dock-selection" data-batch={!!batch}>
              {selection}
            </span>
          )}
          {favorite}
          {modes}
        </>
      )}
      {(!folded || !vertical) && control}
    </div>
  )
}
