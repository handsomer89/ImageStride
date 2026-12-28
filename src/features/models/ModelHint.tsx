import {
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentPropsWithoutRef,
  type KeyboardEvent,
} from 'react'
import { createPortal } from 'react-dom'
import { locale, tr } from '../../i18n/index'
import type { ModelId } from '../../platform/modelTypes'
import { models, observeModels } from '../../platform/models'
import { selectedModels } from './downloadPlan'

// Render in the inspector's own window or the active modal's top layer.
// A sibling or wrapper inside the toolbar would change flex/grid sizing.
function Hint({ anchor, text }: { anchor: HTMLButtonElement; text: string }) {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const tip = ref.current!
    const win = anchor.ownerDocument.defaultView!
    tip.showPopover?.()
    function place() {
      const rect = anchor.getBoundingClientRect()
      const { width, height } = tip.getBoundingClientRect()
      const x = rect.left + (rect.width - width) / 2
      const y = rect.top > height + 12 ? rect.top - height - 6 : rect.bottom + 6
      tip.style.left = Math.max(8, Math.min(x, win.innerWidth - width - 8)) + 'px'
      tip.style.top = Math.max(8, Math.min(y, win.innerHeight - height - 8)) + 'px'
    }
    place()
    win.addEventListener('resize', place)
    win.addEventListener('scroll', place, true)
    return () => {
      win.removeEventListener('resize', place)
      win.removeEventListener('scroll', place, true)
    }
  }, [anchor, text])
  return createPortal(
    <div
      ref={ref}
      className="tb-hint"
      role="tooltip"
      popover="manual"
      style={{ inset: 'auto', margin: 0, whiteSpace: 'normal', maxWidth: 'min(360px, 100vw - 16px)' }}
    >
      <strong>{text}</strong>
    </div>,
    anchor.closest('dialog') ?? anchor.ownerDocument.body,
  )
}

function blockActivation(event: KeyboardEvent<HTMLButtonElement>) {
  if (event.key !== ' ' && event.key !== 'Enter') return
  event.preventDefault()
  event.stopPropagation()
}

// Missing models are the only reason to change native disabled semantics.
// The existing install button remains the sole way to start a download.
export function ModelButton({ requires, ...props }: ComponentPropsWithoutRef<'button'> & { requires?: ModelId[] }) {
  const library = useSyncExternalStore(observeModels, models)
  const [anchor, show] = useState<HTMLButtonElement>()
  const missing = props.disabled && requires && library.loaded
    ? selectedModels(library.catalog, requires)
        .filter((row) => library.state[row.id]?.state !== 'ready')
        .map((row) => tr(row.name))
    : []
  const hint = missing.length ? tr('缺少模型 · {0}', missing.join(locale() === 'zh-CN' ? '、' : ', ')) : ''
  useLayoutEffect(() => {
    if (!hint) show(undefined)
  }, [hint])
  if (!hint) return <button {...props} />
  return (
    <>
      <button
        {...props}
        type="button"
        disabled={false}
        aria-disabled="true"
        aria-description={hint}
        title={undefined}
        style={{ ...props.style, opacity: 0.4, cursor: 'default' }}
        onPointerEnter={(e) => show(e.currentTarget)}
        onPointerLeave={() => show(undefined)}
        onFocus={(e) => show(e.currentTarget)}
        onBlur={() => show(undefined)}
        onKeyDown={blockActivation}
        onKeyUp={blockActivation}
        onClick={(e) => {
          e.preventDefault()
          e.stopPropagation()
        }}
      />
      {anchor && <Hint anchor={anchor} text={hint} />}
    </>
  )
}
