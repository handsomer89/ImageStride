import { tr } from '../../i18n/index'
import { useEffect, useId, useRef, useState, type ReactNode } from 'react'

type Props = {
  label: string
  trigger: ReactNode
  title?: string
  active?: boolean
  disabled?: boolean
  onOpen?: () => void
  children: ReactNode
}

// Keep the control and its disclosure in the same panel. This works in both
// the fixed inspector and the floating drawer, without viewport coordinates.
export default function Popover({ label, trigger, title, disabled, active, onOpen, children }: Props) {
  const [shown, toggle] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const id = useId()
  useEffect(() => {
    if (!shown) return
    const elsewhere = (e: Event) => {
      if (!root.current?.contains(e.target as Node)) toggle(false)
    }
    // A user can press the advertised Ctrl+V while the menu still has focus.
    // Dismiss it without consuming the paste or covering its result.
    const dismiss = () => toggle(false)
    document.addEventListener('pointerdown', elsewhere, true)
    document.addEventListener('focusin', elsewhere, true)
    document.addEventListener('paste', dismiss, true)
    return () => {
      document.removeEventListener('pointerdown', elsewhere, true)
      document.removeEventListener('focusin', elsewhere, true)
      document.removeEventListener('paste', dismiss, true)
    }
  }, [shown])
  function close() {
    toggle(false)
    button.current?.focus({ preventScroll: true })
  }
  return (
    <div
      ref={root}
      className="lb-disclosure"
      onKeyDown={(e) => {
        if (!shown || e.key !== 'Escape') return
        e.stopPropagation()
        e.preventDefault()
        close()
      }}
    >
      <button
        ref={button}
        aria-label={tr(label)}
        aria-controls={shown ? id : undefined}
        aria-expanded={shown}
        title={tr(title) ?? tr(label)}
        className={active ? 'is-active' : undefined}
        disabled={disabled}
        onClick={() => {
          if (!shown) onOpen?.()
          toggle(!shown)
        }}
      >
        {typeof trigger === 'string' ? tr(trigger) : trigger}
      </button>
      {shown && (
        <div
          role="group"
          aria-label={tr(label)}
          className="lb-popover"
          id={id}
          onClick={(e) => {
            if ((e.target as Element).closest('button')) close()
          }}
        >
          {children}
        </div>
      )}
    </div>
  )
}
