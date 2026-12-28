import { tr } from '../../i18n/index'
import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Copy, X } from 'lucide-react'
import type { Photo } from '../../core/model'
import { checkCopyName, copyNameContext } from '../../core/copyNames'
import './renameCopy.css'

type Props = {
  photos: Photo[]
  photo: Photo
  rename: (id: string, stem: string) => string
  close: () => void
}

export default function RenameCopyDialog({ photos, photo, rename, close }: Props) {
  const context = useMemo(() => copyNameContext(photos, photo), [photos, photo])
  const [value, setValue] = useState(context.stem)
  const [error, setError] = useState('')
  const dialog = useRef<HTMLDialogElement>(null)
  const input = useRef<HTMLInputElement>(null)
  useLayoutEffect(() => {
    const node = dialog.current!
    node.showModal()
    input.current?.focus()
    input.current?.select()
    return () => node.close()
  }, [])

  const changed = value.normalize('NFC') !== context.stem.normalize('NFC')
  const problem = error || (changed ? checkCopyName(context, value) : '')
  return createPortal(
    <dialog
      className="fs-copy-name"
      aria-label={tr('重命名副本')}
      ref={dialog}
      onCancel={(event) => {
        event.preventDefault()
        close()
      }}
      onKeyDown={(event) => event.stopPropagation()}
      onKeyUp={(event) => event.stopPropagation()}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault()
          if (problem || !changed) return
          const message = rename(photo.id, value)
          if (message) setError(message)
          else close()
        }}
      >
        <header>
          <Copy size={16} />
          <strong>{tr('重命名副本')}</strong>
          <button type="button" aria-label={tr('关闭')} onClick={close}>
            <X size={16} />
          </button>
        </header>
        <label htmlFor="fs-copy-input">{tr('副本名称')}</label>
        <div className="fs-copy-field">
          <input
            id="fs-copy-input"
            ref={input}
            value={value}
            aria-invalid={!!problem}
            aria-describedby="fs-copy-message"
            autoComplete="off"
            spellCheck={false}
            onChange={(e) => {
              setError('')
              setValue(e.target.value)
            }}
          />
          {context.extension && <span>{context.extension}</span>}
        </div>
        <p id="fs-copy-message" role={problem ? 'alert' : undefined}>
          {tr(problem) || tr('仅修改这张副本的显示名和默认导出名，原片文件不变。')}
        </p>
        {context.source && <small title={context.source}>{tr('原片')}　{context.source}</small>}
        <footer>
          <button type="button" onClick={close}>
            {tr('取消')}
          </button>
          <button type="submit" className="primary" disabled={!changed || !!problem}>
            {tr('确认重命名')}
          </button>
        </footer>
      </form>
    </dialog>,
    document.body,
  )
}
