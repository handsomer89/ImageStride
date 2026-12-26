import { useRef, useState } from 'react'
import { BookmarkPlus, FileDown, FileUp, Check, Trash2, X } from 'lucide-react'
import { readWorkflow, saveWorkflow, workflows, type Workflow } from '../../engine/generation/workflow'
import { downloadPreset } from '../editor/PresetFiles'
import { messageOf } from './GenerationModels'

const key = 'imagestride-workflow-1'
function stored(): Workflow[] {
  try {
    const raw = JSON.parse(localStorage.getItem(key) ?? '[]')
    if (Array.isArray(raw))
      return raw.slice(0, 30).flatMap((item: unknown) => {
        if (typeof item !== 'string') return []
        try {
          return [readWorkflow(item)]
        } catch {
          return []
        }
      })
  } catch {}
  return []
}
type Props = {
  value: Workflow
  noSource: boolean
  onLoad: (row: Workflow, custom: boolean) => void
  warn: (s: string) => void
}
export default function WorkflowShelf({ value, noSource, onLoad, warn }: Props) {
  const [mine, set] = useState(stored)
  const [saving, open] = useState(false)
  const [name, rename] = useState('')
  const picker = useRef<HTMLInputElement>(null)
  function persist(items: Workflow[]) {
    if (items.length > 30) throw Error('本机最多保存 30 个工作流，请先导出并整理。')
    localStorage.setItem(key, JSON.stringify(items.map(saveWorkflow)))
    set(items)
  }
  function save() {
    try {
      const row = { ...value, name: name.trim() }
      if (!row.name) return
      if (
        mine.some((old) => old.name === row.name) &&
        !window.confirm('覆盖已有工作流「' + row.name + '」？')
      )
        return
      persist([row, ...mine.filter((old) => old.name !== row.name)])
      onLoad(row, true)
      open(false)
      warn('')
    } catch (e) {
      warn(messageOf(e))
    }
  }
  function pick(row: Workflow, custom: boolean) {
    if (noSource && row.mode !== 'draw') {
      warn('这个工作流需要先打开一张照片。')
      return
    }
    warn('')
    onLoad(row, custom)
  }
  async function loadFile(file: File) {
    try {
      if (file.size > 24576) throw Error('工作流太大，请选择 24 KiB 以内的 .isflow 文件。')
      pick(readWorkflow(await file.text()), true)
    } catch (e) {
      warn(e instanceof SyntaxError ? '无法识别工作流文件，请检查格式' : messageOf(e))
    }
  }
  function remove() {
    if (!confirm('从本机移除工作流「' + value.name + '」？已生成图片会保留。')) return
    try {
      persist(mine.filter((row) => row.name !== value.name))
    } catch (e) {
      warn(messageOf(e))
    }
  }
  return (
    <div className="gw-shelf">
      <select
        aria-label="选择生成模板"
        value=""
        onChange={(e) => {
          const [group, i] = e.target.value.split('/')
          if (i !== undefined) pick((group === 'mine' ? mine : workflows)[Number(i)], group === 'mine')
        }}
      >
        <option value="" disabled>
          {value.name}
        </option>
        {!!mine.length && (
          <optgroup label="我的工作流">
            {mine.map((w, i) => (
              <option value={'mine/' + i} key={i} disabled={noSource && w.mode !== 'draw'}>
                {w.name}
              </option>
            ))}
          </optgroup>
        )}
        <optgroup label="内置工作流">
          {workflows.map((w, i) => (
            <option value={'preset/' + i} key={w.name} disabled={noSource && w.mode !== 'draw'}>
              {w.name}
            </option>
          ))}
        </optgroup>
      </select>
      <button
        onClick={() => {
          rename(value.name)
          open(!saving)
        }}
        aria-expanded={saving}
      >
        <BookmarkPlus size={15} />
        保存方案
      </button>
      <button
        aria-label="导入工作流"
        title="导入 .isflow（不会自动运行）"
        onClick={() => picker.current?.click()}
      >
        <FileUp size={16} />
      </button>
      <input
        ref={picker}
        type="file"
        hidden
        accept=".isflow"
        aria-label="工作流文件"
        onChange={(e) => {
          const file = e.target.files?.[0]
          e.target.value = ''
          if (file) void loadFile(file)
        }}
      />
      <button
        aria-label="导出工作流"
        title="导出指令和参数，不包含照片与选区"
        onClick={() => {
          try {
            downloadPreset(saveWorkflow(value), 'ImageStride-' + value.name + '.isflow')
            warn('')
          } catch (e) {
            warn(messageOf(e))
          }
        }}
      >
        <FileDown size={16} />
      </button>
      {mine.some((w) => w.name === value.name) && (
        <button title="移除当前工作流" aria-label="移除工作流" onClick={remove}>
          <Trash2 size={15} />
        </button>
      )}
      {saving && (
        <div className="gw-save">
          <label>
            保存到我的工作流
            <input
              maxLength={40}
              aria-label="工作流名称"
              autoFocus
              value={name}
              onChange={(e) => rename(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) save()
                if (e.key === 'Escape') {
                  e.stopPropagation()
                  e.preventDefault()
                  open(false)
                }
              }}
            />
          </label>
          <small>包含提示词和生成参数，不保存照片、参考图、手绘选区或文件路径。</small>
          <div>
            <button onClick={() => open(false)}>
              <X size={14} />
              取消
            </button>
            <button className="primary" disabled={!name.trim()} onClick={save}>
              <Check size={14} />
              保存工作流
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
