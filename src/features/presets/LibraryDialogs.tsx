import { useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Check, Copy, FileDown, Trash2, X } from 'lucide-react'
import type { Preset } from '../../core/model'
import {
  changeFolder,
  editEntry,
  mainFolder,
  type Entry,
  type Item,
  type Shelf,
} from '../../core/presets/library'
import { codeLimit, itemLimit, parseCode, serializePack, shareCode } from '../../core/presets/exchange'
import { downloadPreset } from '../editor/PresetFiles'

type WindowProps = { close: () => void }
type Problem = { error?: string }
export function Dialog({ title, close, children }: WindowProps & { title: string; children: ReactNode }) {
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
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault()
        close()
      }}
      onKeyDown={(e) => e.stopPropagation()}
      onKeyUp={(e) => e.stopPropagation()}
    >
      <header>
        <strong>{title}</strong>
        <button aria-label="关闭" onClick={close}>
          <X size={16} />
        </button>
      </header>
      {children}
    </dialog>,
    document.body,
  )
}
const reason = (e: unknown) => (e instanceof Error ? e.message : '操作未完成，请重试。')
function Warning({ error }: Problem) {
  return error ? (
    <p className="lb-error" role="alert">
      {error}
    </p>
  ) : null
}

export function FolderDialog({
  close,
  shelf,
  folder,
  save,
}: WindowProps & {
  shelf: Shelf
  folder?: string
  save: (next: Shelf, name?: string) => void
}) {
  const [name, rename] = useState(folder ?? '')
  const others = shelf.folders.filter((f) => f !== folder)
  const [position, place] = useState(folder ? shelf.folders.indexOf(folder) : 0)
  const count = folder ? Object.values(shelf.placement).filter((f) => f === folder).length : 0
  const [error, warn] = useState('')
  const [removing, remove] = useState(false)
  function submit() {
    try {
      const next = removing ? undefined : name.trim()
      save(changeFolder(shelf, folder, next, position), next)
    } catch (e) {
      warn(reason(e))
    }
  }
  return (
    <Dialog title={removing ? '删除分类' : folder ? '管理分类' : '新建分类'} close={close}>
      <div>
        {removing ? (
          <p>
            {count
              ? '删除「' + folder + '」后，' + count + ' 款预设将保留并移至「未分类」。'
              : '「' + folder + '」中没有预设，确认删除这个空分类？'}
          </p>
        ) : (
          <label>
            分类名称
            <input
              type="text"
              maxLength={20}
              placeholder="例如 · 秋季婚礼"
              value={name}
              onChange={(e) => {
                warn('')
                rename(e.target.value)
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                  e.preventDefault()
                  submit()
                }
              }}
            />
          </label>
        )}
        {!removing && others.length > 0 && (
          <label>
            分类位置
            <select value={position} onChange={(e) => place(Number(e.target.value))}>
              <option value={0}>首位</option>
              {others.map((f, i) => (
                <option key={f} value={i + 1}>
                  排在「{f}」之后
                </option>
              ))}
            </select>
          </label>
        )}
        <Warning error={error} />
      </div>
      <footer>
        {folder && !removing && (
          <button
            className="lb-delete"
            onClick={() => {
              warn('')
              remove(true)
            }}
          >
            <Trash2 size={14} />
            删除分类
          </button>
        )}
        <button onClick={close}>取消</button>
        <button className="primary" disabled={!removing && !name.trim()} onClick={submit}>
          {removing ? '确认删除' : folder ? '保存' : '新建'}
        </button>
      </footer>
    </Dialog>
  )
}

export type Destination = { folder: string; draft?: string }
export function FolderPicker({
  folders,
  target,
  choose,
}: {
  folders: string[]
  target: Destination
  choose: (target: Destination) => void
}) {
  return (
    <>
      <label>
        移动到分类
        <select value={target.folder} onChange={(e) => choose({ ...target, folder: e.target.value })}>
          {[...folders, mainFolder].map((f) => (
            <option key={f}>{f}</option>
          ))}
          <option value="">＋ 新建分类…</option>
        </select>
      </label>
      {!target.folder && (
        <label>
          新分类名称
          <input
            type="text"
            maxLength={20}
            value={target.draft ?? ''}
            placeholder="例如 · 婚礼精修"
            onChange={(e) => choose({ ...target, draft: e.target.value })}
          />
        </label>
      )}
    </>
  )
}

export function resolveTarget(shelf: Shelf, target: Destination) {
  if (target.folder) return { shelf, folder: target.folder }
  const folder = target.draft?.trim() ?? ''
  return { shelf: changeFolder(shelf, undefined, folder), folder }
}

export function ItemDialog({
  close,
  item,
  shelf,
  presets,
  save,
  add,
  share,
}: WindowProps & {
  item: Item
  shelf: Shelf
  presets: Preset[]
  save: (changes: ReturnType<typeof editEntry>) => void
  add: (items: Entry[]) => void
  share: () => void
}) {
  const [name, rename] = useState(item.preset.name)
  const [target, move] = useState<Destination>({
    folder: item.index === undefined ? mainFolder : item.folder,
  })
  const [removing, remove] = useState(false)
  const [error, warn] = useState('')
  const own = item.index !== undefined
  function submit(duplicate = false) {
    try {
      const { shelf: next, folder } = removing ? { shelf, folder: item.folder } : resolveTarget(shelf, target)
      if (!own || duplicate) {
        const temp = { ...item.preset, name: name.trim() }
        // Apply the same validation used by the rename operation.
        editEntry([item.preset], next, 0, { name: temp.name, folder })
        add([{ preset: temp, folder }])
      } else {
        if (presets[item.index!] !== item.preset) throw Error('预设已变化，请重新选择。')
        save(editEntry(presets, next, item.index!, removing ? undefined : { name: name.trim(), folder }))
      }
    } catch (e) {
      warn(reason(e))
    }
  }
  return (
    <Dialog title={removing ? '删除预设' : own ? '管理预设' : '加入我的预设'} close={close}>
      <div>
        {removing ? (
          <p>从「我的」删除「{item.preset.name}」？已套用这款预设的照片保持不变。</p>
        ) : (
          <>
            <label>
              预设名称
              <input
                type="text"
                maxLength={20}
                value={name}
                onChange={(e) => {
                  warn('')
                  rename(e.target.value)
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                    e.preventDefault()
                    submit()
                  }
                }}
              />
            </label>
            <FolderPicker
              folders={shelf.folders}
              target={target}
              choose={(value) => {
                warn('')
                move(value)
              }}
            />
            {!own && <p>保存一份独立副本，保留推荐预设的原始参数。</p>}
            <button className="lb-share-link" onClick={share} title="分享原始预设">
              <Copy size={14} />
              分享预设
            </button>
          </>
        )}
        <Warning error={error} />
      </div>
      <footer>
        {own && !removing && (
          <>
            <button
              className="lb-delete"
              onClick={() => {
                warn('')
                remove(true)
              }}
            >
              <Trash2 size={14} />
              删除预设
            </button>
            <button onClick={() => submit(true)} disabled={!name.trim()}>
              另存副本
            </button>
          </>
        )}
        <button onClick={close}>取消</button>
        <button className="primary" disabled={!removing && !name.trim()} onClick={() => submit()}>
          {removing ? '确认删除' : own ? '保存' : '加入我的'}
        </button>
      </footer>
    </Dialog>
  )
}

export function CodeDialog({
  active,
  close,
  add,
  folders,
}: WindowProps & { active?: Preset | Entry[]; add: (items: Entry[]) => void; folders: string[] }) {
  const [sharing, show] = useState(!!active)
  const [folder, move] = useState('')
  const [text, input] = useState('')
  const [code, encode] = useState('')
  const [error, warn] = useState('')
  const [busy, loading] = useState(false)
  const [copied, copy] = useState(false)
  const area = useRef<HTMLTextAreaElement>(null)
  const live = useRef(true)
  useEffect(() => {
    live.current = true
    return () => {
      live.current = false
    }
  }, [])
  useEffect(() => {
    if (!sharing || !active) return
    let current = true
    shareCode(active)
      .then((s) => {
        if (current) encode(s)
      })
      .catch((e) => {
        if (current) warn(reason(e))
      })
    return () => {
      current = false
    }
  }, [sharing, active])
  async function load() {
    loading(true)
    try {
      const entries = await parseCode(text)
      if (live.current) add(folder ? entries.map((entry) => ({ ...entry, folder })) : entries)
    } catch (e) {
      if (live.current) warn(reason(e))
    } finally {
      if (live.current) loading(false)
    }
  }
  async function copyText() {
    const node = area.current
    if (!node) return
    node.focus()
    node.select()
    // Electron's application session denies clipboard permissions by
    // default. A normal Copy from an explicit user click works offline.
    let ok = false
    try {
      ok = document.execCommand('copy')
    } catch {}
    if (!ok)
      try {
        await navigator.clipboard.writeText(code)
        ok = true
      } catch {}
    if (!live.current) return
    copy(ok)
    warn(ok ? '' : '已选中完整口令，请按 Ctrl+C 复制。')
  }
  return (
    <Dialog title="预设口令" close={close}>
      <div>
        <div className="lb-dialog-tabs">
          <button
            aria-pressed={sharing}
            disabled={!active || busy}
            onClick={() => {
              show(true)
              warn('')
            }}
          >
            分享口令
          </button>
          <button
            aria-pressed={!sharing}
            disabled={busy}
            onClick={() => {
              show(false)
              warn('')
            }}
          >
            口令导入
          </button>
        </div>
        <p>
          {sharing
            ? Array.isArray(active)
              ? '分享所选 ' + active.length + ' 款预设的分类、参数和内含滤镜。'
              : '分享「' + active?.name + '」的参数和内含滤镜，照片留在本机。'
            : '粘贴完整的 ImageStride 口令，导入后可在「我的」中查看。'}
        </p>
        <textarea
          ref={area}
          spellCheck={false}
          aria-label="ImageStride 口令"
          value={sharing ? code : text}
          readOnly={sharing}
          maxLength={codeLimit}
          placeholder={sharing ? '' : 'IS1.…'}
          onChange={(e) => {
            input(e.target.value)
            warn('')
          }}
        />
        {!sharing && (
          <label className="lb-import-target">
            导入分类
            <select value={folder} onChange={(e) => move(e.target.value)}>
              <option value="">保留原分类</option>
              {[mainFolder, ...folders].map((f) => (
                <option key={f}>{f}</option>
              ))}
            </select>
          </label>
        )}
        <p>仅支持 ImageStride 的 IS1 口令，可离线使用。分享前请确认滤镜的分发权限。</p>
        <Warning error={error} />
      </div>
      <footer>
        <button onClick={close}>完成</button>
        {sharing ? (
          <button className="primary" disabled={!code} onClick={copyText}>
            {copied ? <Check size={14} /> : <Copy size={14} />}
            {copied ? '已复制' : '复制口令'}
          </button>
        ) : (
          <button className="primary" disabled={!text.trim() || busy} onClick={load}>
            {busy ? '校验中' : '导入到我的'}
          </button>
        )}
      </footer>
    </Dialog>
  )
}

export function PackDialog({
  items,
  close,
  selected,
  done,
  share,
}: WindowProps & {
  items: Item[]
  selected?: Item
  done: (count: number) => void
  share: (items: Entry[]) => void
}) {
  const folders = Array.from(new Set(items.map((item) => item.folder)))
  const [chosen, choose] = useState(() => new Set(selected ? [selected.folder] : folders))
  const [busy, loading] = useState(false)
  const [error, warn] = useState('')
  const entries = items.filter((item) => chosen.has(item.folder))
  const live = useRef(true)
  useEffect(() => {
    live.current = true
    return () => {
      live.current = false
    }
  }, [])
  function toggle(folder: string) {
    const next = new Set(chosen)
    if (next.has(folder)) next.delete(folder)
    else next.add(folder)
    choose(next)
    warn('')
  }
  async function save() {
    loading(true)
    try {
      const content = await serializePack(entries)
      if (!live.current) return
      downloadPreset(content, 'ImageStride-' + entries.length + '.ispack')
      done(entries.length)
    } catch (e) {
      if (live.current) warn(reason(e))
    } finally {
      if (live.current) loading(false)
    }
  }
  return (
    <Dialog title="导出预设包" close={close}>
      <div>
        <div className="lb-pack-head">
          <strong>当前列表 · 已选 {entries.length} 款</strong>
          <button
            disabled={busy}
            onClick={() => choose(new Set(chosen.size === folders.length ? [] : folders))}
          >
            {chosen.size === folders.length ? '清空选择' : '全选'}
          </button>
        </div>
        <div className="lb-pack-groups">
          {folders.map((folder) => (
            <label key={folder}>
              <input
                type="checkbox"
                checked={chosen.has(folder)}
                disabled={busy}
                onChange={() => toggle(folder)}
                aria-label={folder}
              />
              <span>{folder}</span>
              <small>{items.filter((item) => item.folder === folder).length}</small>
            </label>
          ))}
        </div>
        <p>导出当前筛选结果中的原始参数、分类和滤镜，不含照片、收藏或近期记录。每包最多 128 款、8 MiB。</p>
        <Warning error={entries.length > itemLimit ? '请减少选择的分类，或先用搜索筛选。' : error} />
      </div>
      <footer>
        <button onClick={close}>取消</button>
        <button
          onClick={() => share(entries)}
          disabled={busy || !entries.length || entries.length > itemLimit}
        >
          <Copy size={14} />
          批量口令
        </button>
        <button
          className="primary"
          disabled={busy || !entries.length || entries.length > itemLimit}
          onClick={save}
        >
          <FileDown size={14} />
          {busy ? '打包中' : '导出 ' + entries.length + ' 款'}
        </button>
      </footer>
    </Dialog>
  )
}
