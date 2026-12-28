import { tr } from '../../i18n/index'
import { RotateCcw } from 'lucide-react'
import { Slider } from '../editor/Adjust'
export type Block<T> = { value: T; onChange: (next: T, title?: string) => void }
type Props = {
  name: string
  full: string
  accessibleName?: string
  value: number
  reset?: number
  min?: number
  max?: number
  step?: number
  bg?: string
  update: (n: number, title?: string) => void
}
export function Control({ full, accessibleName, update, min = -100, ...props }: Props) {
  return (
    <Slider
      {...props}
      min={min}
      accessibleName={accessibleName ?? full}
      onDrag={(v) => update(v)}
      onCommit={(v) => update(v, full)}
    />
  )
}
export function Reset({ title, active, onClick }: { title: string; active: boolean; onClick: () => void }) {
  return (
    <button
      className={'reset' + (active ? ' fin-modified' : '')}
      title={tr('重置{0}', tr(title))}
      aria-label={tr('重置{0}', tr(title))}
      type="button"
      onClick={onClick}
    >
      <RotateCcw size={13} />
    </button>
  )
}
