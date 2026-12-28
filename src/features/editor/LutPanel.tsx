import { usePendingEdit } from '../../app/pendingEdit'
import { tr } from '../../i18n/index'
import { useEffect, useRef, useState } from 'react'
import { Eye, EyeOff, Plus, RotateCcw, Trash2 } from 'lucide-react'
import { hasLut, readCube, validLut, type LutEdit } from '../../engine/lut'
import { Fold, Slider } from './Adjust'
import './lut.css'

type Props = {
  value?: LutEdit
  onChange: (value: LutEdit | undefined, commit: boolean) => void
}
type Saved = { id: string; name: string }

// The browser and desktop have separate local filter collections. A project or
// preset stores its own packed table so collection changes never break exports.
async function filters<T>(
  action: (names: IDBObjectStore, tables: IDBObjectStore) => IDBRequest<T>,
  write = false,
) {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('ImageStride-luts', 1)
    request.onupgradeneeded = () => {
      request.result.createObjectStore('names', { keyPath: 'id' })
      request.result.createObjectStore('tables')
    }
    request.onerror = () => reject(request.error)
    request.onsuccess = () => resolve(request.result)
  })
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(['names', 'tables'], write ? 'readwrite' : 'readonly')
      tx.onabort = () => reject(tx.error)
      const request = action(tx.objectStore('names'), tx.objectStore('tables'))
      tx.oncomplete = () => resolve(request.result)
    })
  } finally {
    db.close()
  }
}

// readCube also runs outside React. Localize its numbered diagnostics
// only for display, keeping the original error available on a language change.
function lutMessage(message: string) {
  const invalid = /^第 (\d+) 行过长或包含非法字符$/.exec(message)
  if (invalid) return tr('第 {0} 行过长或包含非法字符', invalid[1])
  const line = /^第 (\d+) 行 · (.+)$/.exec(message)
  if (line) return tr('第 {0} 行 · {1}', line[1], tr(line[2]))
  const count = /^颜色数据不完整，应有 (\d+) 行，读到 (\d+) 行$/.exec(message)
  if (count) return tr('颜色数据不完整，应有 {0} 行，读到 {1} 行', count[1], count[2])
  return tr(message)
}

function MyFilters({ value, onChange }: Props) {
  const file = useRef<HTMLInputElement>(null)
  const [saved, setSaved] = useState<Saved[]>([])
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(true)
  usePendingEdit(busy)
  const [deleting, setDeleting] = useState<string>()
  const session = useRef<AbortController | null>(null)
  const change = useRef(onChange)
  change.current = onChange
  useEffect(() => {
    const controller = new AbortController()
    session.current = controller
    // Do not load a user's entire collection of grids when expanding the fold.
    filters<Saved[]>((names) => names.getAll())
      .then((list) => {
        if (!controller.signal.aborted) setSaved(list.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN')))
      })
      .catch(() => {
        if (!controller.signal.aborted) setMessage('无法读取本机滤镜库，仍可导入到当前图片')
      })
      .finally(() => {
        if (!controller.signal.aborted) setBusy(false)
      })
    return () => controller.abort()
  }, [])
  useEffect(() => {
    if (!value) {
      setMessage('')
      setDeleting(undefined)
    }
  }, [value])
  const selected = saved.find((entry) => entry.id === value?.libraryId)
  async function importFile(input?: File) {
    const signal = session.current?.signal
    if (!signal || !input || busy) return
    setDeleting(undefined)
    setBusy(true)
    setMessage('')
    try {
      const lut = await readCube(input, signal)
      if (signal.aborted) return
      try {
        const bytes = new TextEncoder().encode(lut.data)
        const hash = await crypto.subtle.digest('SHA-256', bytes)
        const id = Array.from(new Uint8Array(hash), (n) => n.toString(16).padStart(2, '0')).join('')
        signal.throwIfAborted()
        lut.libraryId = id
        const item = saved.find((row) => row.id === id) ?? { id, name: lut.name }
        lut.name = item.name
        await filters((names, tables) => {
          tables.put(lut, id)
          return names.put(item)
        }, true)
        if (!signal.aborted && !saved.includes(item)) setSaved((list) => [...list, item])
      } catch {
        if (!signal.aborted) setMessage('已应用到当前图片，未能加入本机滤镜库')
      }
      if (!signal.aborted) change.current(lut, true)
    } catch (error) {
      if (!signal.aborted) setMessage(error instanceof Error ? error.message : '无法读取此滤镜')
    } finally {
      if (!signal.aborted) setBusy(false)
    }
  }
  async function choose(id: string) {
    const signal = session.current?.signal
    if (!signal || !id || busy) return
    setDeleting(undefined)
    setBusy(true)
    setMessage('')
    try {
      const lut = await filters<LutEdit>((_, tables) => tables.get(id))
      if (!validLut(lut)) throw Error('滤镜数据无效')
      if (!signal.aborted) change.current({ ...lut, strength: value?.strength ?? 100 }, true)
    } catch {
      if (!signal.aborted) setMessage('无法读取滤镜，请重新导入')
    } finally {
      if (!signal.aborted) setBusy(false)
    }
  }
  async function remove(id: string) {
    setBusy(true)
    setMessage('')
    try {
      await filters((names, tables) => {
        tables.delete(id)
        return names.delete(id)
      }, true)
      setSaved((list) => list.filter((entry) => entry.id !== id))
    } catch {
      setMessage('未能从本机滤镜库移除，请重试')
    } finally {
      setBusy(false)
      setDeleting(undefined)
    }
  }
  const valid = !value || validLut(value)
  return (
    <div className="lut-panel" aria-busy={busy}>
      <input
        hidden
        ref={file}
        type="file"
        accept=".cube"
        aria-label={tr('选择 Cube 文件')}
        onChange={(e) => {
          const selectedFile = e.target.files?.[0]
          e.target.value = ''
          void importFile(selectedFile)
        }}
      />
      <div className="lut-library">
        <span>{tr('我的')}</span>
        <select
          aria-label={tr('我的滤镜')}
          title={value?.name}
          disabled={!saved.length || busy}
          value={selected?.id ?? ''}
          onChange={(e) => void choose(e.target.value)}
        >
          <option value="" disabled>
            {(!selected && value?.name) || (saved.length ? tr('选择滤镜') : tr('尚未导入'))}
          </option>
          {saved.map(({ id, name }) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
        {selected && (
          <button
            title={tr('从「我的」移除，保留照片上的效果')}
            aria-label={tr('从我的滤镜移除')}
            disabled={busy}
            onClick={() => setDeleting(selected.id)}
          >
            <Trash2 size={14} />
          </button>
        )}
        <button disabled={busy} className="lut-import" onClick={() => file.current?.click()}>
          <Plus size={14} />
          {tr('导入 .cube')}
        </button>
      </div>
      {selected && deleting === selected.id && (
        <div className="lut-delete">
          <span>{tr('仅从滤镜库移除？')}</span>
          <button disabled={busy} onClick={() => setDeleting(undefined)}>
            {tr('取消')}
          </button>
          <button disabled={busy} onClick={() => void remove(selected.id)}>
            {tr('移除')}
          </button>
        </div>
      )}
      {value && valid && (
        <fieldset disabled={!value.enabled || busy}>
          <Slider
            name="滤镜强度"
            value={value.strength}
            reset={100}
            onDrag={(strength) => onChange({ ...value, strength }, false)}
            onCommit={(strength) => onChange({ ...value, strength }, true)}
          />
        </fieldset>
      )}
      {(!valid || message) && <p role="alert">{!valid ? tr('当前滤镜数据无效，请清除或重新导入。') : lutMessage(message)}</p>}
      <p>
        {value && valid
          ? tr('{0} · {1}{2}³ 网格 · 三线性插值', (value.enabled ? tr('已应用') : tr('已关闭')), (value.sourceSize && value.sourceSize > value.size ? value.sourceSize + '³ → ' : ''), value.size)
          : tr('本地 3D Cube · 2–65 阶 · 最大 16 MiB')}
      </p>
    </div>
  )
}

export default function LutPanel(props: Props & { reveal?: boolean; onReveal?: () => void }) {
  const { value, onChange } = props
  return (
    <Fold
      title="滤镜 · LUT"
      closed
      remember="滤镜 · LUT"
      adjusted={hasLut(value)}
      reveal={props.reveal}
      onReveal={props.onReveal}
      actions={
        value && (
          <>
            <button
              className="reset lut-toggle"
              aria-label={tr('启用滤镜')}
              title={value.enabled ? tr('关闭滤镜') : tr('启用滤镜')}
              aria-pressed={value.enabled}
              onClick={() => onChange({ ...value, enabled: !value.enabled }, true)}
            >
              {value.enabled ? <Eye size={15} /> : <EyeOff size={15} />}
            </button>
            <button
              className="reset"
              title={tr('清除滤镜')}
              aria-label={tr('清除滤镜')}
              onClick={() => onChange(undefined, true)}
            >
              <RotateCcw size={13} />
            </button>
          </>
        )
      }
    >
      <MyFilters {...props} />
    </Fold>
  )
}
