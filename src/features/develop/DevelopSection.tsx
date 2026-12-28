import { tr } from '../../i18n/index'
import { useId, type ReactNode } from 'react'
import { ChevronDown, ChevronRight, RotateCcw } from 'lucide-react'
import type { DevelopFold } from './foldState'

export type DevelopGroup = Exclude<DevelopFold, '滤镜 · LUT'>

type Props = {
  title: DevelopGroup
  expanded: boolean
  adjusted: boolean
  onToggle: () => void
  onReset: () => void
  resetLabel?: string
  actions?: ReactNode
  children: ReactNode
}

export default function DevelopSection({
  title,
  expanded,
  adjusted,
  onToggle,
  onReset,
  resetLabel = tr('重置{0}', tr(title)),
  actions,
  children,
}: Props) {
  const id = useId()
  return (
    <section className="fold ac-section" data-group={title} data-adjusted={adjusted}>
      <div className="fold-header">
        <button
          type="button"
          className="ac-toggle"
          aria-expanded={expanded}
          aria-controls={expanded ? id : undefined}
          aria-description={adjusted ? tr('已调整') : undefined}
          title={adjusted ? tr('{0} · 已调整', tr(title)) : tr(title)}
          onClick={onToggle}
        >
          {expanded ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
          {tr(title)}
          {adjusted && <i className="ac-edited" aria-hidden="true" />}
        </button>
        {actions}
        <button type="button" className="reset" title={tr(resetLabel)} aria-label={tr(resetLabel)} onClick={onReset}>
          <RotateCcw size={13} />
        </button>
      </div>
      {expanded && (
        <div className="fold-body" id={id}>
          {children}
        </div>
      )}
    </section>
  )
}
