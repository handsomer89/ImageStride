import { tr } from '../../i18n/index'
import { useEffect, useState, type KeyboardEvent } from 'react'
import { Eye } from 'lucide-react'

export type Peek = 'a' | 'source' | 'b'
const names = { a: '左侧', source: '原图', b: '右侧' }
const keys = { a: 'A', source: '空格', b: 'B' }
const shortcuts: Partial<Record<string, Peek>> = { KeyA: 'a', KeyB: 'b', Space: 'source' }

// Temporarily cover the split view. The slider keeps focus and its exact
// position. Releasing the key or leaving the window restores the split.
export function usePeek() {
  const [peek, hold] = useState<Peek>()
  useEffect(() => {
    const release = () => hold(undefined)
    window.addEventListener('blur', release)
    return () => window.removeEventListener('blur', release)
  }, [])
  function key(event: KeyboardEvent<HTMLDialogElement>, pressed: boolean) {
    const target = event.target as HTMLElement
    if (pressed && (event.ctrlKey || event.altKey || event.metaKey || target.closest('input,select'))) return
    let view = shortcuts[event.code]
    const button = target.closest<HTMLButtonElement>('button[data-peek]')
    if (button && (event.code === 'Enter' || event.code === 'Space')) view = button.dataset.peek as Peek
    if (!view) return
    event.preventDefault()
    if (!event.repeat) hold((prev) => (pressed ? view : prev === view ? undefined : prev))
  }
  const buttons = (
    <div className="ar-peek" role="group" aria-label={tr('按住临时查看')}>
      {(['a', 'source', 'b'] as const).map((view) => (
        <button
          key={view}
          type="button"
          data-peek={view}
          aria-label={tr('按住查看{0}', tr(names[view]))}
          aria-pressed={peek === view}
          title={tr('按住查看{0}（{1}）', tr(names[view]), tr(keys[view]))}
          onPointerDown={(e) => {
            if (e.button !== 0 || !e.isPrimary) return
            e.preventDefault()
            e.currentTarget.setPointerCapture(e.pointerId)
            hold(view)
          }}
          onPointerUp={() => hold(undefined)}
          onLostPointerCapture={() => hold(undefined)}
        >
          {view === 'source' ? (
            <>
              <Eye size={13} />
              {tr('按住原图')}
            </>
          ) : (
            keys[view]
          )}
        </button>
      ))}
    </div>
  )
  return { peek, buttons, key }
}
