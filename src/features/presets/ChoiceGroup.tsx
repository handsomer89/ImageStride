import { tr } from '../../i18n/index'
import { useId, useState, type ReactNode } from 'react'
import { ChevronDown, ChevronRight } from 'lucide-react'
import type { RegionChoice } from './choiceGroups'
import './choiceGroups.css'

type Props = {
  title: string
  checked: number
  total: number
  toggle: (enabled: boolean) => void
  summary: string
  children: ReactNode
  regions?: boolean
}

export function ChoiceGroup({ title, checked, total, toggle, summary, children, regions }: Props) {
  const id = useId()
  const [expanded, expand] = useState<boolean>()
  const show = expanded ?? total <= (regions ? 3 : 6)
  const Icon = show ? ChevronDown : ChevronRight
  return (
    <div className="sy-group sy-disclosure">
      <label className="sy-title">
        <input
          type="checkbox"
          checked={checked === total}
          ref={(node) => {
            if (node) node.indeterminate = checked > 0 && checked < total
          }}
          onChange={(e) => toggle(e.target.checked)}
        />
        {tr(title)}
      </label>
      <div className="sy-choice">
        <button
          type="button"
          aria-controls={id}
          aria-expanded={show}
          aria-label={tr(show ? '收起{0}' : '展开{0}', tr(title))}
          onClick={() => expand(!show)}
        >
          <Icon size={14} />
          <span>
            {tr(regions ? '已选 {0} / {1} 层' : '已选 {0} / {1} 项', checked, total)}
          </span>
          <small title={tr(summary)}>
            {show ? (regions ? tr('在新照片重新识别，不复制笔刷') : tr('收起')) : tr(summary)}
          </small>
        </button>
        <div id={id} hidden={!show}>
          {children}
        </div>
      </div>
    </div>
  )
}

export function RegionChecks({
  choices,
  selected,
  change,
}: {
  choices: RegionChoice[]
  selected: number[]
  change: (ids: number[]) => void
}) {
  return (
    <div className="preset-regions" role="group" aria-label={tr('按层选择智能选区')}>
      {choices.map(({ index, target, summary }) => (
        <label key={index}>
          <input
            type="checkbox"
            aria-label={tr('第 {0} 层 {1}', (index + 1), tr(target))}
            checked={selected.includes(index)}
            onChange={(e) =>
              change(e.target.checked ? [...selected, index] : selected.filter((v) => v !== index))
            }
          />
          <span>
            {String(index + 1).padStart(2, '0')}　{tr(target)}
          </span>
          <small>{tr(summary)}</small>
        </label>
      ))}
    </div>
  )
}
