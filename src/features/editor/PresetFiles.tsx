import { usePendingEdit } from '../../app/pendingEdit'
import { locale, tr } from '../../i18n/index'
import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Copy, FileDown, FileUp, FolderPlus, PackageOpen, Plus, Share2, X } from 'lucide-react'
import Popover from '../presets/Popover'
import { presetTitle } from '../presets/display'
import type { Preset } from '../../core/model'
import { parseHubCode } from '../../core/hub'
import { readFiles } from '../../core/presets/exchange'
import { placeImports, type Entry } from '../../core/presets/library'
import './presetFiles.css'

type LocalImportProps = {
  add: (entries: Entry[]) => Preset[]
  folder?: string
  done: (message: string) => void
  createFolder?: () => void
}
type Props = {
  active?: Preset
  heading: string
  count: number
  folder?: string
  add?: LocalImportProps['add']
  code: (source: Preset) => void
  hub: (initialCode?: string) => void
  exportFile: (preset: Preset) => void
  onDismiss?: () => void
  onOtherPaste?: () => boolean
  pack: () => void
  xmp: (preset: Preset) => void
  canPack: boolean
  capture: () => void
}

export function downloadPreset(text: string, name: string) {
  const blob = new Blob([text], { type: 'application/octet-stream' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = name
  document.body.append(link)
  try {
    link.click()
  } finally {
    link.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 30000)
  }
}

// readFiles prefixes each diagnostic with its source filename. Keep that
// prefix opaque even when a filename contains separators or a translated term.
function importNote(line: string) {
  if (locale() === 'zh-CN') return line
  const file = /^([\s\S]*\.(?:xmp|islook|ispack) · )(.+)$/i.exec(line)
  if (!file) return tr(line)
  const notes = file[2].split(/(?<=。) /).map((text) => {
    const xmp = /^XMP 数值格式错误 · (.+)$/.exec(text)
    if (xmp) return tr('XMP 数值格式错误 ·') + ' ' + xmp[1]
    if (text.startsWith('已跳过 '))
      return tr('已跳过') + ' ' + text.slice(4).replaceAll('、', ', ').replace(/ 等$/, ' ' + tr('等'))
    return tr(text)
  })
  return file[1] + notes.join(' ')
}

function Notice({ lines, close }: { lines: string[]; close: () => void }) {
  return (
    <div className="pf-notice" role="alert">
      <button type="button" aria-label={tr('关闭预设提示')} onClick={close}>
        <X size={14} />
      </button>
      {importNote(lines[0])}
      {lines.length > 1 && (
        <details>
          <summary>{tr('其余 {0} 个文件', lines.length - 1)}</summary>
          {lines.slice(1).map((text, i) => (
            <div key={i}>{importNote(text)}</div>
          ))}
        </details>
      )}
    </div>
  )
}

// Local files remain available while the remote catalog is loading or offline.
// Discard pending file reads when the user closes the shared library.
export function LocalPresetImport({ add, folder, done, createFolder }: LocalImportProps) {
  const input = useRef<HTMLInputElement>(null)
  const latest = useRef({ add, done })
  latest.current = { add, done }
  const task = useRef<symbol>(undefined)
  const [busy, loading] = useState(false)
  usePendingEdit(busy)
  const [error, warn] = useState<{ lines: string[]; dialog?: HTMLDialogElement | null }>()
  useEffect(
    () => () => {
      task.current = undefined
    },
    [],
  )

  async function open(files: File[]) {
    if (!files.length || task.current) return
    const id = Symbol()
    const dialog = input.current?.closest('dialog')
    task.current = id
    loading(true)
    warn(undefined)
    try {
      const { entries, failures, warnings, xmp, skipped } = await readFiles(files)
      if (id !== task.current || (dialog && !dialog.open)) return
      if (!entries.length) {
        warn({ lines: failures.length ? failures : ['未找到有效的预设。'], dialog })
        return
      }
      const added = latest.current.add(placeImports(entries, folder))
      const notes = [
        added.length === 1 ? tr('已导入「{0}」', added[0].name) : tr('已导入 {0} 款预设', added.length),
      ]
      if (xmp) notes.push(tr('XMP 按近似值转换'))
      if (skipped) notes.push(tr('已跳过 {0} 项', skipped))
      if (failures.length) notes.push(tr('{0} 个文件导入失败', failures.length), importNote(failures[0]))
      else if (warnings.length) notes.push(importNote(warnings[0]))
      latest.current.done(notes.join(locale() === 'en-US' ? '. ' : '。'))
    } catch (e) {
      if (id === task.current) warn({ lines: [e instanceof Error ? e.message : '读取预设失败。'], dialog })
    } finally {
      if (id === task.current) {
        task.current = undefined
        loading(false)
      }
    }
  }
  const report = error && <Notice lines={error.lines} close={() => warn(undefined)} />
  return (
    <div className="pf-local-import">
      <input
        ref={input}
        hidden
        type="file"
        multiple
        accept=".xmp,.islook,.ispack"
        aria-label={tr('选择 XMP 或 ISLOOK 预设')}
        onChange={(e) => {
          const files = Array.from(e.target.files ?? [])
          e.target.value = ''
          void open(files)
        }}
      />
      <button
        type="button"
        className="pf-from-disk"
        disabled={busy}
        aria-busy={busy}
        onClick={() => input.current?.click()}
        title={
          folder
            ? tr('XMP 和 ISLOOK 将导入「{0}」，ISPACK 保留原分类。', folder)
            : tr('可多选 XMP、ISLOOK 和 ISPACK 文件，支持离线导入')
        }
      >
        <FileUp size={15} />
        {busy ? tr('读取中…') : tr('从文件导入')}
      </button>
      {createFolder && (
        <button
          type="button"
          disabled={busy}
          title={tr('新建分类')}
          aria-label={tr('新建分类')}
          onClick={createFolder}
        >
          <FolderPlus size={15} />
        </button>
      )}
      {error?.dialog ? createPortal(report, error.dialog) : report}
    </div>
  )
}

export default function PresetFiles({
  active,
  heading,
  count,
  code,
  hub,
  exportFile,
  pack,
  canPack,
  xmp,
  onDismiss,
  onOtherPaste,
  capture,
}: Props) {
  const [error, warn] = useState('')
  function browse(initialCode?: string) {
    warn('')
    if (initialCode) hub(initialCode)
    else hub()
  }

  // An explicit paste may target a toolbar button, a thumbnail or the canvas.
  // Leave editable fields and dialogs alone, and never treat a broken code as a photo edit.
  const paste = useEffectEvent((event: ClipboardEvent) => {
    if (!onOtherPaste || event.defaultPrevented || document.querySelector('dialog[open]')) return
    const target = event.target
    if (
      target instanceof HTMLElement &&
      (target.isContentEditable || target.closest('textarea,select,input:not([type=range])'))
    )
      return
    const text = event.clipboardData?.getData('text/plain') ?? ''
    event.preventDefault()
    const address = parseHubCode(text)
    if (address?.kind === 'preset') browse(text.trim())
    else if (address?.kind === 'workflow') warn('请在「AI 生成 → 导入」粘贴工作流口令。')
    else if (address?.kind === 'model') warn('请在「设置 → 高级设置 → 模型与算法 → 模型共享库」粘贴模型口令。')
    else if (/^\s*I\s*S\s*\d+/i.test(text) || !onOtherPaste())
      warn('请复制预设共享库中以 IS2.P. 开头的完整口令。')
    else warn('')
  })
  useEffect(() => {
    const handle = (event: ClipboardEvent) => paste(event)
    window.addEventListener('paste', handle)
    return () => window.removeEventListener('paste', handle)
  }, [])

  return (
    <section className="preset-files" aria-label={tr('本地预设文件')}>
      <div className="panel-title pf-title">
        <strong title={tr('共 {0} 款', count)}>{tr(heading)}</strong>
        <button
          type="button"
          className="pf-browse"
          title={tr('浏览共享库或从文件导入 · Ctrl+V 粘贴预设口令')}
          aria-keyshortcuts="Control+V"
          aria-haspopup="dialog"
          onClick={() => browse()}
        >
          {tr('导入')}
        </button>
        <Popover label="导出" title="保存当前效果、导出或分享预设" trigger="导出">
          <button onClick={capture}>
            <Plus size={15} />
            {tr('保存当前效果为预设')}
          </button>
          <hr />
          <p title={active && presetTitle(active)}>
            {active ? presetTitle(active) : tr('选择预设后可导出单款')}
          </p>
          <button disabled={!active} aria-label={tr('导出预设')} onClick={() => active && exportFile(active)}>
            <FileDown size={15} />
            {tr('导出预设')}<span>.islook</span>
          </button>
          <button onClick={pack} disabled={!canPack} aria-label={tr('导出预设包')}>
            <PackageOpen size={15} />
            {tr('导出预设包')}<span>.ispack</span>
          </button>
          <button onClick={() => active && xmp(active)} disabled={!active} aria-label={tr('导出 XMP')}>
            <FileDown size={15} />
            {tr('导出调色')}<span>.xmp</span>
          </button>
          <button onClick={() => active && code(active)} disabled={!active}>
            {active?.hubCode ? <Copy size={15} /> : <Share2 size={15} />}
            {active?.hubCode ? tr('复制共享口令') : tr('分享到共享库')}
          </button>
        </Popover>
        {onDismiss && (
          <button aria-label={tr('关闭预设')} title={tr('关闭预设 Esc')} onClick={onDismiss}>
            <X size={16} />
          </button>
        )}
      </div>
      {error && <Notice lines={[error]} close={() => warn('')} />}
    </section>
  )
}
