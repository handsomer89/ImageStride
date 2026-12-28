import { tr } from '../../i18n/index'
import { useState, type ReactNode } from 'react'
import { ChevronDown, ChevronRight } from 'lucide-react'

type Props = {
  title: string
  closed?: boolean
  filtered: boolean
  adjusted: boolean
  actions?: ReactNode
  children: ReactNode
}

// Keep the editor's normal fold positions independent of its compact review.
// This leaves only one set of sliders in the DOM and in keyboard navigation.
export default function PortraitSection({ title, closed, filtered, adjusted, actions, children }: Props) {
  const [expanded, setExpanded] = useState({ normal: !closed, review: true })
  if (filtered && !adjusted) return null
  const view = filtered ? 'review' : 'normal'
  const open = expanded[view]
  return (
    <section className="fold">
      <div className="fold-header">
        <button onClick={() => setExpanded({ ...expanded, [view]: !open })} aria-expanded={open}>
          {open ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
          {tr(title)}
          {adjusted && !filtered && <i className="pt-edited" aria-hidden="true" />}
        </button>
        {actions}
      </div>
      {open && <div className="fold-body">{children}</div>}
    </section>
  )
}
