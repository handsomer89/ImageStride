import { useEffect, useMemo, useRef, useState } from 'react'
import { Check, ChevronLeft, ChevronRight, Download, FolderOpen, TriangleAlert, X } from 'lucide-react'
import { Zip, ZipPassThrough } from 'fflate'
import { desktop } from '../../platform/desktop'
import { Thumbnail } from '../library/Filmstrip'
import type { Edit } from '../../core/model'
import './export.css'

type Photo = { id: string; name: string; width: number; height: number; thumb: string; edit: Edit }
type Props = {
  items: Photo[]
  render: (id: string, maxEdge: number) => Promise<HTMLCanvasElement>
  onClose: () => void
  onExported: (ids: string[]) => void
}
type Progress = { done: number; total: number; name: string }

function filenames(items: Photo[], suffix: string, custom: string | null, extension: string) {
  const used = new Set<string>()
  return items.map((item, index) => {
    const number = items.length > 1 ? '_' + String(index + 1).padStart(3, '0') : ''
    const raw =
      custom === null ? item.name.replace(/\.[^.]+$/, '') + suffix : (custom.trim() || 'ImageStride') + number
    // Keep each output a single, portable filename even with pasted path characters.
    const safe = raw.normalize('NFC').replace(/[\x00-\x1f<>:"/\\|?*]/g, '_')
    let stem =
      Array.from(safe)
        .slice(0, 80)
        .join('')
        .trim()
        .replace(/[. ]+$/, '') || 'ImageStride'
    if (
      /^(con|conin\$|conout\$|aux|nul|prn|clock\$|com[\d¹²³]|lpt[\d¹²³])$/i.test(stem.split('.')[0].trim()) ||
      stem.startsWith('.')
    )
      stem = '_' + stem
    let name = stem + '.' + extension
    for (let n = 2; used.has(name.toLowerCase()); n++) name = stem + '_' + n + '.' + extension
    used.add(name.toLowerCase())
    return name
  })
}

function encode(canvas: HTMLCanvasElement, format: string, quality: number) {
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob?.size && blob.type === format) resolve(blob)
        else reject(new Error('编码失败，请减小输出尺寸后重试'))
      },
      format,
      quality / 100,
    )
  })
}

// JPEG and PNG are already compressed. Stream stored entries into Blob chunks
// so a large batch doesn't require another contiguous JS buffer for the archive.
function archive() {
  const chunks: Blob[] = []
  let bytes = 0
  let complete = false
  let error: Error | null = null
  const zip = new Zip((err, data, final) => {
    if (err) {
      error = err
      return
    }
    chunks.push(new Blob([new Uint8Array(data)]))
    bytes += data.length
    complete = final
  })
  return {
    add(name: string, data: Uint8Array) {
      if (bytes + data.length > 0xff000000) throw new Error('ZIP 太大，请分批导出')
      const file = new ZipPassThrough(name)
      zip.add(file)
      file.push(data, true)
      if (error) throw error
    },
    finish() {
      zip.end()
      if (error) throw error
      if (!complete) throw new Error('打包失败，请分批导出')
      return new Blob(chunks, { type: 'application/zip' })
    },
  }
}

function download(blob: Blob, name: string) {
  const link = document.createElement('a')
  link.href = URL.createObjectURL(blob)
  link.download = name
  document.body.appendChild(link)
  try {
    link.click()
  } finally {
    link.remove()
    setTimeout(() => URL.revokeObjectURL(link.href), 60_000)
  }
}

export default function ExportDialog({ items, render, onClose, onExported }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const job = useRef<AbortController | null>(null)
  const [index, setIndex] = useState(0)
  const [format, setFormat] = useState('image/jpeg')
  const [quality, setQuality] = useState(95)
  const [resize, setResize] = useState(false)
  const [edge, setEdge] = useState('2048')
  const [custom, setCustom] = useState(false)
  const [suffix, setSuffix] = useState('_精修')
  const [base, setBase] = useState('ImageStride')
  const [progress, setProgress] = useState<Progress | null>(null)
  const [stopping, setStopping] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [failed, setFailed] = useState<string[]>([])
  const [done, setDone] = useState(false)
  const [folder, setFolder] = useState('')
  const [picking, setPicking] = useState(false)
  const [paused, setPaused] = useState(false)
  const [written, setWritten] = useState(new Map<string, string>())
  const names = useMemo(
    () => filenames(items, suffix, custom ? base : null, format === 'image/png' ? 'png' : 'jpg'),
    [items, suffix, custom, base, format],
  )
  const count = items.length
  const current = Math.min(index, count - 1)
  const photo = items[current]
  const filename = written.get(photo?.id) ?? names[current]
  const maxEdge = resize ? Number(edge) : 0
  const valid = !resize || (Number.isInteger(maxEdge) && maxEdge >= 1 && maxEdge <= 65535)
  const scale = photo && maxEdge && valid ? Math.min(1, maxEdge / Math.max(photo.width, photo.height)) : 1
  const output = (length: number) => Math.max(1, Math.round(length * scale))

  useEffect(() => {
    const node = dialog.current
    node?.showModal()
    return () => {
      node?.close()
      job.current?.abort()
      job.current = null
    }
  }, [])

  function closeOrCancel() {
    if (!job.current) {
      onClose()
      return
    }
    job.current.abort()
    setStopping(true)
  }

  async function chooseFolder() {
    if (!desktop || picking || job.current) return
    setPicking(true)
    try {
      const path = await desktop.pickExportFolder()
      if (path) {
        setFolder(path)
        setError('')
      }
    } catch {
      setError('无法读取文件夹，请重新选择')
    } finally {
      setPicking(false)
    }
  }

  async function showFolder() {
    try {
      await desktop?.revealExport(folder)
      setError('')
    } catch {
      setError('无法打开文件夹，请检查导出位置')
    }
  }

  async function start() {
    if (job.current || !valid || picking || (desktop && !folder)) return
    const pending = new Set(failed)
    const batch = items
      .map(({ id }, i) => ({ id, name: names[i] }))
      .filter(({ id }) => !pending.size || pending.has(id))
    if (!batch.length) return
    const controller = new AbortController()
    const { signal } = controller
    job.current = controller
    setError('')
    setMessage('')
    setPaused(false)
    const success: string[] = []
    const skipped: string[] = []
    const saved = new Map(written)
    let firstError = ''
    try {
      const zip = !desktop && batch.length > 1 ? archive() : null
      let single: Blob | undefined
      if (zip && batch.length >= 65535) throw new Error('照片过多，请分批导出')
      for (const { id, name } of batch) {
        if (signal.aborted) break
        setProgress({ done: success.length + skipped.length, total: batch.length, name })
        await new Promise((resolve) => setTimeout(resolve, 0))
        if (signal.aborted) break
        let blob: Blob
        try {
          const canvas = await render(id, maxEdge)
          if (signal.aborted) break
          blob = await encode(canvas, format, quality)
          if (signal.aborted) break
          if (desktop) {
            const bytes = new Uint8Array(await blob.arrayBuffer())
            if (signal.aborted) break
            // A write already in flight must finish and count towards the saved photos.
            saved.set(id, await desktop.writeExport(folder, name, bytes))
          }
        } catch (err) {
          skipped.push(id)
          const reason = err instanceof Error ? err.message : '处理失败'
          firstError ||= name + ' · ' + reason.replace(/^Error invoking remote method .*?: Error: /, '')
          continue
        }
        if (zip) zip.add(name, new Uint8Array(await blob.arrayBuffer()))
        else if (!desktop) single = blob
        success.push(id)
      }
      if (signal.aborted && !desktop) {
        setMessage('导出已取消')
        return
      }
      if (success.length) {
        if (zip) download(zip.finish(), 'ImageStride_' + success.length + '张.zip')
        else if (single) download(single, batch[0].name)
        else setWritten(saved)
        onExported(success)
      }
      if (signal.aborted && success.length < batch.length) {
        const remaining = batch.filter(({ id }) => !saved.has(id))
        setFailed(remaining.map(({ id }) => id))
        setPaused(true)
        setMessage('已取消，已导出 ' + saved.size + ' 张，剩余 ' + remaining.length + ' 张')
        return
      }
      setFailed(skipped)
      if (skipped.length) {
        const summary = desktop
          ? '已导出 ' + saved.size + ' 张，'
          : success.length
            ? success.length + ' 张已发起下载，'
            : ''
        setError(summary + skipped.length + ' 张失败。' + firstError)
      } else {
        setDone(true)
        setMessage(desktop ? '已导出 ' + saved.size + ' 张照片' : '已发起下载，请在浏览器下载列表中查看')
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '无法导出，请重试')
    } finally {
      if (job.current === controller) {
        job.current = null
        setProgress(null)
        setStopping(false)
      }
    }
  }

  if (!photo) return null
  return (
    <dialog
      ref={dialog}
      className="ex-dialog"
      aria-label="导出照片"
      onKeyDown={(e) => e.stopPropagation()}
      onKeyUp={(e) => e.stopPropagation()}
      onCancel={(e) => {
        e.preventDefault()
        closeOrCancel()
      }}
    >
      <header className="ex-header">
        <strong>导出照片</strong>
        <span>已选 {count} 张</span>
        <button
          type="button"
          className="ex-close"
          aria-label={progress ? '取消导出' : '关闭'}
          onClick={closeOrCancel}
        >
          <X size={17} />
        </button>
      </header>
      {desktop && (
        <div className="ex-destination">
          <span>导出位置</span>
          <div title={folder}>{folder || '请选择本地文件夹'}</div>
          <button type="button" onClick={done ? showFolder : chooseFolder} disabled={picking || !!progress}>
            <FolderOpen size={15} />
            {done ? '打开文件夹' : folder ? '更改文件夹' : '选择文件夹'}
          </button>
        </div>
      )}
      <div className="ex-body">
        <section className="ex-preview" aria-label="导出预览">
          <div className="ex-image" aria-label={photo.name}>
            <Thumbnail thumb={photo.thumb} edit={photo.edit} gallery />
          </div>
          {count > 1 && (
            <div className="ex-step">
              <button aria-label="上一张" disabled={current === 0} onClick={() => setIndex(current - 1)}>
                <ChevronLeft size={15} />
              </button>
              {current + 1} / {count}
              <button
                aria-label="下一张"
                disabled={current + 1 === count}
                onClick={() => setIndex(current + 1)}
              >
                <ChevronRight size={15} />
              </button>
            </div>
          )}
          <div className="ex-filename" title={filename}>
            {filename}
          </div>
          <span>
            {output(photo.width)} × {output(photo.height)} px
          </span>
        </section>
        <fieldset className="ex-controls" disabled={!!progress || done}>
          <div className="ex-field">
            <span>图片格式</span>
            <div className="ex-segment">
              <button aria-pressed={format === 'image/jpeg'} onClick={() => setFormat('image/jpeg')}>
                JPEG
              </button>
              <button aria-pressed={format === 'image/png'} onClick={() => setFormat('image/png')}>
                PNG
              </button>
            </div>
          </div>
          <div className="ex-field">
            <span>图片质量</span>
            {format === 'image/jpeg' ? (
              <div className="ex-quality">
                <input
                  type="range"
                  min="1"
                  max="100"
                  value={quality}
                  aria-label="图片质量"
                  onChange={(e) => setQuality(Number(e.target.value))}
                />
                <output>{quality}%</output>
              </div>
            ) : (
              <small>无损压缩</small>
            )}
          </div>
          <hr />
          <label className="ex-field">
            <span>输出尺寸</span>
            <select value={resize ? 'edge' : 'full'} onChange={(e) => setResize(e.target.value === 'edge')}>
              <option value="full">原尺寸</option>
              <option value="edge">限制长边</option>
            </select>
          </label>
          <div className="ex-field">
            <span>长边</span>
            {resize ? (
              <div className="ex-edge">
                <input
                  aria-label="长边像素"
                  type="number"
                  min="1"
                  max="65535"
                  value={edge}
                  aria-invalid={!valid}
                  onChange={(e) => setEdge(e.target.value)}
                />
                <small>px · 不放大</small>
              </div>
            ) : (
              <small>保留裁剪后的像素尺寸</small>
            )}
          </div>
          <hr />
          <label className="ex-field">
            <span>文件命名</span>
            <select value={custom ? 'base' : 'suffix'} onChange={(e) => setCustom(e.target.value === 'base')}>
              <option value="suffix">原文件名 + 后缀</option>
              <option value="base">{count > 1 ? '自定义名称 + 序号' : '自定义名称'}</option>
            </select>
          </label>
          <label className="ex-field">
            <span>{custom ? '名称' : '后缀'}</span>
            <input
              type="text"
              maxLength={48}
              value={custom ? base : suffix}
              placeholder={custom ? 'ImageStride' : '可留空'}
              onChange={(e) => (custom ? setBase(e.target.value) : setSuffix(e.target.value))}
            />
          </label>
        </fieldset>
      </div>
      <footer className="ex-footer">
        <div className="ex-status" role="status">
          {progress ? (
            <div className="ex-progress">
              <div>
                {stopping ? '正在取消…' : progress.done + 1 + ' / ' + progress.total + '　' + progress.name}
              </div>
              <progress value={progress.done} max={progress.total} />
            </div>
          ) : !valid || error ? (
            <span className="ex-warning">
              <TriangleAlert size={15} />
              {!valid ? '长边须为 1 至 65535 的整数' : error}
            </span>
          ) : (
            <span>
              {done ? <Check size={15} /> : <Download size={15} />}
              {message ||
                (desktop
                  ? '同名文件自动编号，保留已有文件'
                  : count > 1
                    ? '打包为 ZIP，下载到本机'
                    : '通过浏览器下载到本机')}
            </span>
          )}
        </div>
        {!done && (
          <button className="ex-secondary" disabled={stopping} onClick={closeOrCancel}>
            {progress ? '取消导出' : '取消'}
          </button>
        )}
        {!progress && (
          <button
            className="ex-primary"
            disabled={!valid || picking || (!!desktop && !folder)}
            onClick={done ? onClose : start}
          >
            {done
              ? '完成'
              : paused
                ? '继续导出 ' + failed.length + ' 张'
                : failed.length
                  ? '重试失败项'
                  : '导出 ' + count + ' 张'}
          </button>
        )}
      </footer>
    </dialog>
  )
}
