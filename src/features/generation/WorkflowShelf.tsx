import { tr } from '../../i18n/index'
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { BookmarkPlus, ChevronDown, FileDown, FileUp, Check, X } from 'lucide-react'
import { sameEdit } from '../../core/equality'
import { readWorkflow, saveWorkflow, startWorkflow, type Workflow } from '../../engine/generation/workflow'
import { downloadPreset } from '../editor/PresetFiles'
import { messageOf } from './GenerationModels'
import { catalog, preferences, remember, removeEntry, type Entry, type Preferences } from './gallery'
import { importedWorkflow, readLibrary, writeLibrary, type SavedWorkflow } from './workflowLibrary'
import { createPreviewReader, removePreview } from './workflowPreviews'
import TemplateGallery, { Illustration } from './TemplateGallery'
import './gallery.css'

const key = 'imagestride-workflow-1'
const prefsKey = 'imagestride-workflow-library-1'
function readPrefs(entries: Entry[]) {
  try {
    return preferences(JSON.parse(localStorage.getItem(prefsKey) ?? 'null'), entries)
  } catch {
    return preferences(null, entries)
  }
}
function stored(): SavedWorkflow[] {
  try {
    return readLibrary(localStorage.getItem(key))
  } catch {}
  return readLibrary(null)
}
type Props = {
  value: Workflow
  noSource: boolean
  onLoad: (row: Workflow, custom: boolean) => void
  onRename: (name: string) => void
  warn: (s: string) => void
}
export default function WorkflowShelf({ value, noSource, onLoad, onRename, warn }: Props) {
  const [items, setItems] = useState(stored)
  const [previews] = useState(() => createPreviewReader())
  const entries = useMemo(() => catalog(items), [items])
  const [prefs, setPrefs] = useState(() => readPrefs(entries))
  const [origin, setOrigin] = useState<string>()
  useEffect(() => {
    if (origin && origin !== value.name) setOrigin(undefined)
  }, [value.name, origin])
  const current = entries.find((row) => row.key === value.name && (row.starter || row.key === origin))
  // Starter titles and dedicated tool defaults are UI labels. Never use
  // their translations as library keys, file names or generation prompts.
  const builtIn = startWorkflow({ mode: value.mode, initialTemplate: value.name })
  const defaultTool = !current && !origin && builtIn.name === value.name && builtIn.prompt === value.prompt
  const displayName = current?.starter || defaultTool ? tr(value.name) : value.name
  const customScene =
    value.mode === 'background' && current && current.workflow.prompt.trim() !== value.prompt.trim()
  const [popup, open] = useState<'save' | 'gallery' | null>(null)
  const [notice, notify] = useState('')
  const [name, rename] = useState('')
  const picker = useRef<HTMLInputElement>(null)
  const gallery = useRef<HTMLButtonElement>(null)
  const saveButton = useRef<HTMLButtonElement>(null)
  const slot = useRef<HTMLDivElement>(null)
  const galleryId = useId()
  function importFile() {
    open(null)
    notify('')
    picker.current?.click()
  }
  useEffect(() => {
    if (!notice) return
    const id = window.setTimeout(() => notify(''), 5000)
    return () => window.clearTimeout(id)
  }, [notice])
  function dismiss() {
    open(null)
    if (popup === 'gallery') gallery.current?.focus()
    else if (popup === 'save') saveButton.current?.focus()
  }
  useEffect(() => {
    if (!popup) return
    function leave(e: Event) {
      if (e.target instanceof Node && !slot.current?.contains(e.target)) open(null)
    }
    document.addEventListener('pointerdown', leave, true)
    document.addEventListener('focusin', leave, true)
    return () => {
      document.removeEventListener('pointerdown', leave, true)
      document.removeEventListener('focusin', leave, true)
    }
  }, [popup])
  function rememberPrefs(next: Preferences) {
    setPrefs(next)
    try {
      localStorage.setItem(prefsKey, JSON.stringify(next))
    } catch {
      warn(tr('无法写入本机，工作流的收藏与最近记录仅本次有效。'))
    }
  }
  function persist(next: SavedWorkflow[]) {
    const data = writeLibrary(next)
    try {
      localStorage.setItem(key, data)
    } catch {
      throw Error('无法保存到本机，请检查可用空间或整理本地工作流。')
    }
    setItems(next)
  }
  function save() {
    try {
      const row = { ...value, name: name.trim() }
      if (!row.name) return
      const prior = items.find((old) => old.workflow.name === row.name)
      if (prior && !window.confirm(tr('覆盖已有工作流「{0}」？', row.name))) return
      // Keep the local illustration when editing a previously downloaded recipe.
      const item = prior?.starter && sameEdit(prior.workflow, row)
        ? prior
        : { workflow: row, code: prior?.code, preview: prior?.preview }
      persist([item, ...items.filter((old) => old !== prior)])
      // Renaming a draft must retain the comparison, mask and reference image.
      onRename(row.name)
      setOrigin(row.name)
      dismiss()
      warn('')
    } catch (e) {
      warn(messageOf(e))
    }
  }
  function exportFile() {
    open(null)
    try {
      downloadPreset(saveWorkflow(value), 'ImageStride-' + value.name + '.isflow')
      warn('')
    } catch (e) {
      warn(messageOf(e))
    }
  }
  function pick(row: Workflow, custom: boolean) {
    if (noSource && row.mode !== 'draw') {
      warn(tr('这个工作流需要先打开一张照片。'))
      return
    }
    warn('')
    setOrigin(row.name)
    onLoad(row, custom)
    dismiss()
  }
  async function loadFile(field: HTMLInputElement) {
    const file = field.files?.[0]
    field.value = ''
    if (!file) return
    warn('')
    try {
      if (file.size > 24576) throw Error('工作流太大，请选择 24 KiB 以内的 .isflow 文件。')
      const text = await file.text()
      if (field !== picker.current) return
      const workflow = readWorkflow(text)
      const item = importedWorkflow(items, workflow)
      persist([item, ...items])
      const { name } = item.workflow
      const ready = !noSource || workflow.mode === 'draw'
      if (ready) {
        pick(item.workflow, true)
        rememberPrefs(remember(prefs, name))
      }
      const message = tr(name === workflow.name ? '已导入「{0}」' : '已有同名工作流，已另存为「{0}」', name)
      notify(message + (ready ? '' : tr('。打开照片后即可使用。')))
    } catch (e) {
      if (field !== picker.current) return
      warn(e instanceof SyntaxError ? '无法识别工作流文件，请检查格式。' : messageOf(e))
    }
  }
  function remove(row: Entry) {
    const next = removeEntry(items, prefs, row)
    persist(next.items)
    if (row.code && !next.items.some((item) => item.code === row.code))
      void removePreview(row.code).catch(() => {})
    rememberPrefs(next.prefs)
    if (current?.key === row.key) setOrigin(undefined)
    notify('')
  }
  return (
    <div
      ref={slot}
      onKeyDown={(e) => {
        if (!popup || e.nativeEvent.isComposing) return
        e.stopPropagation()
        if (e.key === 'Escape') {
          e.preventDefault()
          dismiss()
        }
      }}
    >
      <div className="gw-shelf">
        <button
          ref={gallery}
          className="gw-template-button"
          aria-label={tr('选择工作流')}
          title={tr(customScene ? '已修改「{0}」的背景描述' : '选择工作流 · {0}', displayName)}
          aria-expanded={popup === 'gallery'}
          aria-haspopup="dialog"
          aria-controls={popup === 'gallery' ? galleryId : undefined}
          onClick={() => open(popup === 'gallery' ? null : 'gallery')}
        >
          <Illustration
            previews={previews}
            entry={customScene ? undefined : current}
            tool={customScene ? undefined : value.name}
          />
          <span>{customScene ? tr('自定义背景') : displayName}</span>
          <ChevronDown size={15} />
        </button>
        <button
          ref={saveButton}
          title={tr('保存工作流')}
          onClick={() => {
            rename(value.name)
            open(popup === 'save' ? null : 'save')
          }}
          aria-expanded={popup === 'save'}
        >
          <BookmarkPlus size={15} />
          {tr('保存')}
        </button>
        <button title={tr('从本机导入 .isflow 文件')} onClick={importFile}>
          <FileUp size={16} />
          {tr('导入')}
        </button>
        <button title={tr('导出工作流文件')} onClick={exportFile}>
          <FileDown size={16} />
          {tr('导出')}
        </button>
        {notice && !popup && (
          <div role="status" className="gw-import-notice">
            {notice}
          </div>
        )}
        <input
          ref={picker}
          type="file"
          hidden
          accept=".isflow"
          aria-label={tr('工作流文件')}
          onChange={(event) => void loadFile(event.currentTarget)}
        />
        {popup === 'save' && (
          <div className="gw-save">
            <label>
              {tr('工作流名称')}
              <input
                maxLength={40}
                aria-label={tr('工作流名称')}
                autoFocus
                value={name}
                onChange={(e) => rename(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                    e.preventDefault()
                    save()
                  }
                }}
              />
            </label>
            <small>{tr('包含提示词和生成参数，不保存照片、参考图、手绘选区或文件路径。')}</small>
            <div>
              <button onClick={dismiss}>
                <X size={14} />
                {tr('取消')}
              </button>
              <button className="primary" disabled={!name.trim()} onClick={save}>
                <Check size={14} />
                {tr('保存工作流')}
              </button>
            </div>
          </div>
        )}
      </div>
      {popup === 'gallery' && (
        <TemplateGallery
          id={galleryId}
          previews={previews}
          entries={entries}
          prefs={prefs}
          current={current}
          noSource={noSource}
          importFile={importFile}
          remove={remove}
          favorite={(row) => rememberPrefs(remember(prefs, row.key, true))}
          select={(row) => {
            pick(row.workflow, !row.starter)
            rememberPrefs(remember(prefs, row.key))
          }}
          close={dismiss}
        />
      )}
    </div>
  )
}
