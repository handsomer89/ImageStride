import { tr } from '../../i18n/index'
import { useEffect, useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide-react'

type Props = { title: string; close: () => void; children: ReactNode }

export function Dialog({ title, close, children }: Props) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    const name = dialog.querySelector<HTMLInputElement>('input[type=text]')
    name?.select()
    return () => dialog.close()
  }, [])
  return createPortal(
    <dialog
      ref={ref}
      className="lb-dialog"
      aria-label={tr(title)}
      onCancel={(e) => {
        e.preventDefault()
        close()
      }}
      onKeyDown={(e) => e.stopPropagation()}
      onKeyUp={(e) => e.stopPropagation()}
    >
      <header>
        <strong>{tr(title)}</strong>
        <button aria-label={tr('关闭')} onClick={close}>
          <X size={16} />
        </button>
      </header>
      {children}
    </dialog>,
    document.body,
  )
}
