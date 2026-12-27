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
        {title}
      </label>
      <div className="sy-choice">
        <button
          type="button"
          aria-controls={id}
          aria-expanded={show}
          aria-label={(show ? '收起' : '展开') + title}
          onClick={() => expand(!show)}
        >
          <Icon size={14} />
          <span>
            已选 {checked} / {total} {regions ? '层' : '项'}
          </span>
          <small title={summary}>
            {show ? (regions ? '在新照片重新识别，不复制笔刷' : '收起') : summary}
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
    <div className="preset-regions" role="group" aria-label="按层选择智能选区">
      {choices.map(({ index, target, summary }) => (
        <label key={index}>
          <input
            type="checkbox"
            aria-label={'第 ' + (index + 1) + ' 层 ' + target}
            checked={selected.includes(index)}
            onChange={(e) =>
              change(e.target.checked ? [...selected, index] : selected.filter((v) => v !== index))
            }
          />
          <span>
            {String(index + 1).padStart(2, '0')}　{target}
          </span>
          <small>{summary}</small>
        </label>
      ))}
    </div>
  )
}
