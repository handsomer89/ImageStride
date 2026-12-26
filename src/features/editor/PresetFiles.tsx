import { useEffect, useRef, useState } from 'react'
import { FileDown, FileUp, X } from 'lucide-react'
import type { Preset } from '../../core/model'
import { presetFileName, readPresetFile, serializePreset, uniquePresetName } from '../../core/presetFiles'
import './presetFiles.css'

type Props = { presets: Preset[]; onAdd: (preset: Preset) => void; active?: Preset }
type Notice = { text: string; error?: boolean; detail?: string }

function download(preset: Preset) {
  const blob = new Blob([serializePreset(preset)], { type: 'application/octet-stream' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = presetFileName(preset)
  document.body.append(link)
  try {
    link.click()
  } finally {
    link.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 30000)
  }
}

export default function PresetFiles({ presets, onAdd, active }: Props) {
  const [notice, message] = useState<Notice>()
  const [busy, loading] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const current = useRef({ presets, onAdd })
  current.current = { presets, onAdd }
  const ticket = useRef(0)
  useEffect(
    () => () => {
      ticket.current++
    },
    [],
  )

  async function open(file?: File) {
    if (!file || busy) return
    const id = ++ticket.current
    loading(true)
    message(undefined)
    try {
      const { preset, xmp, skipped, notes } = await readPresetFile(file)
      if (id !== ticket.current) return
      const name = uniquePresetName(preset.name, current.current.presets)
      current.current.onAdd({ ...preset, name })
      const text = '已导入「' + name + '」' + (xmp ? '。XMP 近似转换，效果可能与 Adobe 不同。' : '')
      if (skipped.length) {
        notes.push(
          '已跳过 ' +
            skipped.length +
            ' 项 · ' +
            skipped.slice(0, 20).join('、') +
            (skipped.length > 20 ? ' 等' : ''),
        )
      }
      message({
        text: text + (skipped.length ? ' 已跳过 ' + skipped.length + ' 项。' : ''),
        detail: notes.join(' '),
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
      download(active)
      message({ text: '已发起导出 · ' + presetFileName(active) })
    } catch (error) {
      message({ error: true, text: error instanceof Error ? error.message : '导出预设失败' })
    }
  }
  return (
    <section className="preset-files" aria-label="本地预设文件">
      <input
        ref={input}
        hidden
        type="file"
        accept=".xmp,.islook"
        aria-label="选择 XMP 或 ISLOOK 预设"
        onChange={(e) => {
          const f = e.target.files?.[0]
          e.target.value = ''
          void open(f)
        }}
      />
      <div className="pf-tools">
        <button
          className="pf-import"
          disabled={busy}
          onClick={() => input.current?.click()}
          title="从本地导入 .xmp 或 .islook 预设"
        >
          <FileUp size={14} />
          {busy ? '正在读取' : '导入预设'}
        </button>
        <button
          disabled={!active || busy}
          onClick={save}
          title={active ? '导出「' + active.name + '」为 .islook' : '请先选中一款预设'}
        >
          <FileDown size={14} />
          导出预设
        </button>
      </div>
      {notice ? (
        <div role={notice.error ? 'alert' : 'status'} className="pf-notice">
          <button aria-label="关闭预设提示" onClick={() => message(undefined)}>
            <X size={12} />
          </button>
          {notice.text}
          {notice.detail && (
            <details>
              <summary>转换说明</summary>
              {notice.detail}
            </details>
          )}
        </div>
      ) : (
        <small>可导入 XMP 或 ISLOOK · 单个文件 ≤ 1 MiB</small>
      )}
    </section>
  )
}
