import { useEffect, useRef, useState } from 'react'
import {
  ChevronDown,
  CopyPlus,
  FileDown,
  FileUp,
  FolderPlus,
  PackageOpen,
  Plus,
  Settings2,
  Share2,
  TextCursorInput,
  X,
} from 'lucide-react'
import Popover from '../presets/Popover'
import type { Preset } from '../../core/model'
import { presetFileName, serializePreset } from '../../core/presetFiles'
import { readFiles } from '../../core/presets/exchange'
import { placeImports, type Entry } from '../../core/presets/library'
import './presetFiles.css'

type Notice = { text: string; error?: boolean; detail?: string[] }
type Props = {
  active?: Preset
  heading: string
  count: number
  folder?: string
  add: (entries: Entry[]) => Preset[]
  code: (source?: Preset) => void
  createFolder: () => void
  manage?: () => void
  personal?: boolean
  clearPreview: () => void
  onDismiss?: () => void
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

export default function PresetFiles({
  add,
  active,
  heading,
  count,
  folder,
  code,
  pack,
  canPack,
  xmp,
  createFolder,
  manage,
  personal,
  clearPreview,
  onDismiss,
  capture,
}: Props) {
  const [notice, message] = useState<Notice>()
  const [busy, loading] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const current = useRef(add)
  current.current = add
  const ticket = useRef(0)
  useEffect(() => {
    if (!notice || notice.error || notice.detail?.length) return
    const id = window.setTimeout(() => message(undefined), 4500)
    return () => window.clearTimeout(id)
  }, [notice])
  useEffect(
    () => () => {
      ticket.current++
    },
    [],
  )
  async function open(files: File[]) {
    if (!files.length || busy) return
    const id = ++ticket.current
    loading(true)
    message(undefined)
    try {
      const { entries, failures, warnings, xmp, skipped } = await readFiles(files)
      if (id !== ticket.current) return
      if (!entries.length) {
        message({ error: true, text: failures[0] ?? '未找到有效的预设。', detail: failures.slice(1) })
        return
      }
      const added = current.current(placeImports(entries, folder))
      const text =
        added.length === 1 ? '已导入「' + added[0].name + '」' : '已导入 ' + added.length + ' 款预设'
      message({
        text:
          text +
          (xmp ? '。XMP 按近似值转换。' : '') +
          (skipped ? ' 已跳过 ' + skipped + ' 项。' : '') +
          (failures.length ? ' ' + failures.length + ' 个文件导入失败。' : ''),
        detail: [...failures, ...warnings],
      })
    } catch (error) {
      if (id === ticket.current)
        message({ error: true, text: error instanceof Error ? error.message : '读取预设失败' })
    } finally {
      if (id === ticket.current) loading(false)
    }
  }
  function save() {
    if (!active) return
    try {
      const file = presetFileName(active)
      downloadPreset(serializePreset(active), file)
      message({ text: '已发起导出 · ' + file })
    } catch (error) {
      message({ error: true, text: error instanceof Error ? error.message : '导出预设失败' })
    }
  }
  function pick() {
    clearPreview()
    input.current?.click()
  }
  return (
    <section className="preset-files" aria-label="本地预设文件">
      <input
        ref={input}
        hidden
        type="file"
        multiple
        accept=".xmp,.islook,.ispack"
        aria-label="选择 XMP 或 ISLOOK 预设"
        onChange={(e) => {
          const files = Array.from(e.target.files ?? [])
          e.target.value = ''
          void open(files)
        }}
      />
      <div className="panel-title">
        <strong>
          {heading}
          <small>{count}</small>
        </strong>
        <button
          className="lb-capture"
          disabled={busy}
          aria-label="保存整套效果"
          title="把当前照片的调色、人像、衣物等效果保存为一款预设"
          onClick={() => {
            clearPreview()
            capture()
          }}
        >
          <CopyPlus size={14} />
          <span>保存整套</span>
        </button>
        <Popover
          label="分享预设"
          title="分享、导出与管理预设"
          trigger={
            <>
              <Share2 size={14} />
              <span>分享</span>
            </>
          }
          disabled={busy || (!active && !canPack)}
          onOpen={clearPreview}
        >
          {active && <p title={active.name}>{active.name}</p>}
          <button onClick={() => code(active)} disabled={!active} aria-label="预设口令">
            <TextCursorInput size={15} />
            分享口令
          </button>
          <button disabled={!active} aria-label="导出预设" onClick={save}>
            <FileDown size={15} />
            导出完整预设<span>.islook</span>
          </button>
          <button onClick={() => active && xmp(active)} disabled={!active} aria-label="导出 XMP">
            <FileDown size={15} />
            导出调色<span>.xmp</span>
          </button>
          <button onClick={pack} disabled={!canPack} aria-label="导出预设包">
            <PackageOpen size={15} />
            批量分享<span>口令 / 文件</span>
          </button>
          {manage && (
            <>
              <hr />
              <button onClick={manage}>
                {personal ? <Settings2 size={15} /> : <CopyPlus size={15} />}
                {personal ? '管理预设' : '加入我的'}
              </button>
            </>
          )}
        </Popover>
        <div className="lb-import">
          <button
            disabled={busy}
            aria-label="导入预设"
            onClick={pick}
            title={
              folder
                ? 'XMP 和 ISLOOK 将导入「' + folder + '」，ISPACK 保留原分类。'
                : '从本地导入预设，支持多选'
            }
          >
            <Plus size={14} />
            {busy ? '读取中' : '导入'}
          </button>
          <Popover
            label="更多导入方式"
            title="从口令导入、新建分类"
            disabled={busy}
            trigger={<ChevronDown size={13} />}
            onOpen={clearPreview}
          >
            <button onClick={pick}>
              <FileUp size={15} />
              从本地导入
            </button>
            <button onClick={() => code()}>
              <TextCursorInput size={15} />
              口令导入
            </button>
            <hr />
            <button onClick={createFolder}>
              <FolderPlus size={15} />
              新建分类
            </button>
          </Popover>
        </div>
        {onDismiss && (
          <button aria-label="关闭预设" title="关闭预设 Esc" onClick={onDismiss}>
            <X size={16} />
          </button>
        )}
      </div>
      {notice && (
        <div role={notice.error ? 'alert' : 'status'} className="pf-notice">
          <button aria-label="关闭预设提示" onClick={() => message(undefined)}>
            <X size={12} />
          </button>
          {notice.text}
          {!!notice.detail?.length && (
            <details>
              <summary>转换说明</summary>
              {notice.detail.map((text, i) => (
                <div key={i}>{text}</div>
              ))}
            </details>
          )}
        </div>
      )}
    </section>
  )
}
