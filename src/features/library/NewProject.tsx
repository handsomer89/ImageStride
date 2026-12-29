import { useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { FolderOpen, FolderPlus } from 'lucide-react'
import { tr } from '../../i18n/index'
import './home.css'

type Props = {
  name: string
  directory: string
  browse: () => Promise<string | undefined>
  cancel: () => void
  create: (name: string) => Promise<boolean>
}

export function NewProject({ name, directory, browse, cancel, create }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const [value, setValue] = useState(name)
  const [folder, setFolder] = useState(directory)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useLayoutEffect(() => {
    const node = dialog.current!
    node.showModal()
    input.current?.select()
    return () => node.close()
  }, [])

  async function chooseFolder() {
    setBusy(true)
    setError('')
    try {
      const selected = await browse()
      if (selected) setFolder(selected)
    } catch {
      setError('无法使用所选目录，请选择其他位置。')
    } finally {
      setBusy(false)
    }
  }

  async function submit() {
    if (busy || !value.trim()) return
    setBusy(true)
    setError('')
    try {
      if (await create(value.trim())) return
    } catch {
      // Keep the same selection and let the user correct the name or location.
    }
    setBusy(false)
    setError('无法创建项目，请检查名称、写入权限和磁盘空间。')
  }

  return createPortal(
    <dialog
      className="new-project-dialog"
      aria-label={tr('新建项目')}
      ref={dialog}
      onCancel={(e) => {
        e.preventDefault()
        if (!busy) cancel()
      }}
      onKeyDown={(e) => e.stopPropagation()}
      onKeyUp={(e) => e.stopPropagation()}
    >
      <form onSubmit={(e) => { e.preventDefault(); void submit() }}>
        <header>
          <FolderPlus size={19} />
          <strong>{tr('新建项目')}</strong>
        </header>
        <label htmlFor="project-title">{tr('项目名称')}</label>
        <div className="project-title-field">
          <input
            ref={input}
            id="project-title"
            maxLength={80}
            autoComplete="off"
            spellCheck={false}
            disabled={busy}
            value={value}
            onChange={(e) => {
              setValue(e.target.value)
              setError('')
            }}
          />
          <span>.isproject</span>
        </div>
        <label htmlFor="project-folder">{tr('保存位置')}</label>
        <button
          id="project-folder"
          type="button"
          aria-label={tr('保存位置')}
          title={folder}
          disabled={busy}
          onClick={chooseFolder}
        >
          <span dir="auto">{folder}</span>
          <FolderOpen size={17} />
        </button>
        {error && <p role="alert">{tr(error)}</p>}
        <footer>
          <button type="button" disabled={busy} onClick={cancel}>{tr('取消')}</button>
          <button type="submit" className="primary" disabled={busy || !value.trim()}>{tr('创建项目')}</button>
        </footer>
      </form>
    </dialog>,
    document.body,
  )
}
