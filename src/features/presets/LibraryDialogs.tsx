import { usePendingEdit } from '../../app/pendingEdit'
import { folderTitle, presetTitle } from './display'
import { tr } from '../../i18n/index'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Dialog } from './PresetDialog'
export { Dialog } from './PresetDialog'
import { Copy, FileDown, Trash2 } from 'lucide-react'
import type { Preset, Photo } from '../../core/model'
import PreviewExport, { type PreviewFrames } from './PreviewExport'
import { exportKeywords, useKeywordEditor } from './KeywordEditor'
import { openHub, parseHubCode } from '../../core/hub'
import { ShareCode } from '../hub/HubDialog'
import {
  changeFolder,
  editEntry,
  mainFolder,
  type Entry,
  type Item,
  type Shelf,
} from '../../core/presets/library'
import { itemLimit, serializePack } from '../../core/presets/exchange'
import { downloadPreset } from '../editor/PresetFiles'

type WindowProps = { close: () => void }
type Problem = { error?: string }
const reason = (e: unknown) => (e instanceof Error ? e.message : '操作未完成，请重试。')
function Warning({ error }: Problem) {
  return error ? (
    <p className="lb-error" role="alert">
      {tr(error)}
    </p>
  ) : null
}

export function FolderDialog({
  items,
  close,
  shelf,
  folder,
  save,
}: WindowProps & {
  shelf: Shelf
  items: Item[]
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
              ? tr('删除「{0}」后，{1} 款预设将保留并移至「未分类」。', folder, count)
              : tr('「{0}」中没有预设，确认删除这个空分类？', folder)}
          </p>
        ) : (
          <label>
            {tr('分类名称')}
            <input
              type="text"
              maxLength={20}
              placeholder={tr('例如 · 秋季婚礼')}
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
            {tr('分类位置')}
            <select value={position} onChange={(e) => place(Number(e.target.value))}>
              <option value={0}>{tr('首位')}</option>
              {others.map((f, i) => (
                <option key={f} value={i + 1}>
                  {tr('排在「{0}」之后', folderTitle(f, items))}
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
            {tr('删除分类')}
          </button>
        )}
        <button onClick={close}>{tr('取消')}</button>
        <button className="primary" disabled={!removing && !name.trim()} onClick={submit}>
          {removing ? tr('确认删除') : folder ? tr('保存') : tr('新建')}
        </button>
      </footer>
    </Dialog>
  )
}

export type Destination = { folder: string; draft?: string }
export function FolderPicker({
  items,
  folders,
  target,
  choose,
}: {
  folders: string[]
  items: Item[]
  target: Destination
  choose: (target: Destination) => void
}) {
  return (
    <>
      <label>
        {tr('移动到分类')}
        <select value={target.folder} onChange={(e) => choose({ ...target, folder: e.target.value })}>
          {[...folders, mainFolder].map((f) => (
            <option key={f} value={f}>{folderTitle(f, items)}</option>
          ))}
          <option value="">{tr('＋ 新建分类…')}</option>
        </select>
      </label>
      {!target.folder && (
        <label>
          {tr('新分类名称')}
          <input
            type="text"
            maxLength={20}
            value={target.draft ?? ''}
            placeholder={tr('例如 · 婚礼精修')}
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
  items,
  close,
  item,
  shelf,
  presets,
  save,
  add,
  share,
  confirmRemove,
}: WindowProps & {
  confirmRemove?: boolean
  items: Item[]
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
  const [removing, remove] = useState(!!confirmRemove && item.index !== undefined)
  const [error, warn] = useState('')
  const own = item.index !== undefined
  const draft = useMemo(() => ({ ...item.preset, name: name.trim() }), [item.preset, name])
  const keywords = useKeywordEditor(draft, target.folder || target.draft, true)
  function submit(duplicate = false) {
    try {
      if (!removing && keywords.invalid) return
      const { shelf: next, folder } = removing ? { shelf, folder: item.folder } : resolveTarget(shelf, target)
      const changes = { name: draft.name, folder, keywords: keywords.value }
      if (!own || duplicate) {
        // Validate the copy before addEntries resolves any duplicate names.
        const [copy] = editEntry([item.preset], next, 0, changes).presets
        delete copy.hubCode
        add([{ preset: copy, folder }])
      } else {
        if (presets[item.index!] !== item.preset) throw Error('预设已变化，请重新选择。')
        save(editEntry(presets, next, item.index!, removing ? undefined : changes))
      }
    } catch (e) {
      warn(reason(e))
    }
  }
  return (
    <Dialog title={removing ? '删除预设' : '管理预设'} close={close}>
      <div>
        {removing ? (
          <p>{tr('从本地删除「')}{presetTitle(item.preset)}{tr('」？已套用这款预设的照片保持不变。')}</p>
        ) : (
          <>
            <label>
              {tr('预设名称')}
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
              items={items}
              folders={shelf.folders}
              target={target}
              choose={(value) => {
                warn('')
                move(value)
              }}
            />
            {keywords.input}
            <button className="lb-share-link" onClick={share} title={tr('分享原始预设')}>
              <Copy size={14} />
              {tr('分享预设')}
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
              {tr('删除预设')}
            </button>
            <button onClick={() => submit(true)} disabled={!name.trim() || keywords.invalid}>
              {tr('另存副本')}
            </button>
          </>
        )}
        <button onClick={close}>{tr('取消')}</button>
        <button
          className="primary"
          disabled={!removing && (!name.trim() || keywords.invalid)}
          onClick={() => submit()}
        >
          {removing ? tr('确认删除') : tr('保存')}
        </button>
      </footer>
    </Dialog>
  )
}

export function CodeDialog({active, close, save}: WindowProps & {active:Preset;save:()=>void}) {
  const code = active.hubCode && parseHubCode(active.hubCode)?.kind === 'preset' ? active.hubCode : undefined
  return <Dialog title={code ? '共享口令' : '分享到共享库'} close={close}>
    <div>
      <strong>{presetTitle(active)}</strong>
      {code ? <>
        <p>{tr('口令指向共享库中的原版。对方在预设面板按 Ctrl+V 即可查看。')}</p>
        <ShareCode code={code} />
      </> : <>
        <p>{tr('先导出预设，确认预览图可以公开，再前往 GitHub 提交。收录后可在共享库复制口令。')}</p>
        <p>{tr('只想私下分享时，直接发送导出的文件即可。')}</p>
      </>}
    </div>
    <footer>
      {!code && <button onClick={openHub}>{tr('前往 GitHub')}</button>}
      <button className="primary" onClick={save}><FileDown size={14}/>{tr('导出预设')}</button>
    </footer>
  </Dialog>
}

function PackKeywords({
  item,
  close,
  save,
}: WindowProps & { item: Item; save: (preset: Preset) => void }) {
  const keywords = useKeywordEditor(item.preset, item.folder)
  return (
    <Dialog title="设置关键词" close={close}>
      <div>
        <strong>{presetTitle(item.preset)}</strong>
        {keywords.input}
      </div>
      <footer>
        <button onClick={close}>{tr('取消')}</button>
        <button
          className="primary"
          disabled={keywords.invalid}
          onClick={() => save({ ...item.preset, keywords: keywords.value })}
        >
          {tr('完成')}
        </button>
      </footer>
    </Dialog>
  )
}

export function PackDialog({
  items,
  close,
  selected,
  done,
  photo,
  frames,
}: WindowProps & {
  items: Item[]
  selected?: Item
  done: (count: number) => void
  photo?: Photo
  frames?: PreviewFrames
}) {
  const folders = Array.from(new Set(items.map((item) => item.folder)))
  const [chosen, choose] = useState(() => new Set(selected ? [selected.folder] : folders))
  const [busy, loading] = useState(false)
  usePendingEdit(busy)
  const [error, warn] = useState('')
  const [editing, edit] = useState<Item>()
  const [drafts, setDrafts] = useState<Record<string, Preset>>({})
  const [include, includePreviews] = useState(true)
  const initial = useMemo(
    () => items.map((item) => ({
      ...item,
      preset: { ...item.preset, keywords: exportKeywords(item.preset, item.folder) },
    })),
    [items],
  )
  const entries = initial
    .filter((item) => chosen.has(item.folder))
    .map((item) => ({ ...item, preset: drafts[item.id] ?? item.preset }))
  function record(preset: Preset) {
    if (!editing) return
    const { hubCode: _original, ...copy } = preset
    setDrafts((previous) => ({ ...previous, [editing.id]: copy }))
    edit(undefined)
    warn('')
  }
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
      // Keep the original preview while editing, even if a particular
      // export omits images. Re-enabling the option must restore the pair.
      const content = await serializePack(
        include
          ? entries
          : entries.map(({ folder, preset }) => ({ folder, preset: { ...preset, preview: undefined } })),
      )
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
          <strong>{tr('当前列表 · 已选 {0} 款', entries.length)}</strong>
          <button
            disabled={busy}
            onClick={() => choose(new Set(chosen.size === folders.length ? [] : folders))}
          >
            {chosen.size === folders.length ? tr('清空选择') : tr('全选')}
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
                aria-label={folderTitle(folder, items)}
              />
              <span>{folderTitle(folder, items)}</span>
              <small>{items.filter((item) => item.folder === folder).length}</small>
            </label>
          ))}
        </div>
        <label className="lb-pack-preview-choice">
          <input
            type="checkbox"
            checked={include}
            disabled={busy}
            onChange={(e) => {
              includePreviews(e.target.checked)
              warn('')
            }}
          />
          {tr('包含预览图')}
        </label>
        {!!entries.length && (
          <details className="lb-pack-previews">
            <summary>
              {include
                ? tr('逐项设置关键词和预览图 · {0} 款带图', entries.filter((e) => e.preset.preview).length)
                : tr('逐项设置关键词')}
            </summary>
            <div className="lb-pack-entries">
              {entries.map((item) => (
                <button
                  key={item.id}
                  disabled={busy}
                  aria-label={tr('编辑「{0}」关键词{1}', presetTitle(item.preset), (include ? tr('和预览图') : ''))}
                  onClick={() => edit(item)}
                >
                  <div>
                    <strong>{presetTitle(item.preset)}</strong>
                    <small>{item.preset.keywords?.join(' · ') || tr('无关键词')}</small>
                  </div>
                  <span>{include && item.preset.preview ? tr('有预览图 · ') : ''}{tr('编辑')}</span>
                </button>
              ))}
            </div>
          </details>
        )}
        <p>{tr('每包最多 128 款、8 MiB。分享前请核对分类名、建议关键词和预览图。')}</p>
        {editing && (include ? (
          <PreviewExport
            preset={editing.preset}
            folder={editing.folder}
            photo={photo}
            frames={frames}
            confirmLabel="完成"
            close={() => edit(undefined)}
            save={record}
          />
        ) : (
          <PackKeywords item={editing} close={() => edit(undefined)} save={record} />
        ))}
        <Warning error={entries.length > itemLimit ? '请减少选择的分类，或先用搜索筛选。' : error} />
      </div>
      <footer>
        <button onClick={close}>{tr('取消')}</button>
        <button
          className="primary"
          disabled={busy || !entries.length || entries.length > itemLimit}
          onClick={save}
        >
          <FileDown size={14} />
          {busy ? tr('打包中') : tr('导出 {0} 款', entries.length)}
        </button>
      </footer>
    </Dialog>
  )
}
