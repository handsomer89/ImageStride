import { tr } from '../../i18n/index'
import { toolLabel } from '../editor/toolLabels'
import type { Field, FieldGroup } from '../../engine/matching/style'
import { ChevronDown } from 'lucide-react'

type Props = { groups: FieldGroup[]; excluded: Set<Field>; onChange: (next: Set<Field>) => void }

export default function Fields({ groups, excluded, onChange }: Props) {
  const toggle = (items: Field[], active: boolean) => {
    const next = new Set(excluded)
    for (const key of items)
      if (active) next.delete(key)
      else next.add(key)
    onChange(next)
  }
  if (!groups.length) return <p className="mt-subtle">{tr('样片人物暂无调整，可先查找其他照片中的同一人。')}</p>
  return (
    <div className="mt-fields">
      {groups.map((group) => {
        const fields = group.entries.map((e) => e.key)
        const used = fields.filter((k) => !excluded.has(k)).length
        return (
          <div key={group.title}>
            <input
              type="checkbox"
              aria-label={tr('同步{0}', toolLabel(group.title))}
              ref={(el) => {
                if (el) el.indeterminate = used > 0 && used < fields.length
              }}
              checked={used === fields.length}
              onChange={(e) => toggle(fields, e.target.checked)}
            />
            <details>
              <summary>
                <span>{toolLabel(group.title)}</span>
                <small>
                  {used}/{fields.length}
                </small>
                <ChevronDown size={13} />
              </summary>
              {group.entries.map(({ key, name, value }) => (
                <label key={key}>
                  <input
                    type="checkbox"
                    checked={!excluded.has(key)}
                    onChange={(e) => toggle([key], e.target.checked)}
                  />
                  <span>{toolLabel(name)}</span>
                  <small>{value}</small>
                </label>
              ))}
            </details>
          </div>
        )
      })}
    </div>
  )
}
