import { useEffect, useMemo, useRef, useState } from 'react'
import { Check, ChevronLeft, ChevronRight, Download, TriangleAlert, X } from 'lucide-react'
import { Zip, ZipPassThrough } from 'fflate'
import { Thumbnail } from './Filmstrip'
import type { Edit } from './model'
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
    // Keep each ZIP entry a single, portable filename even with pasted path characters.
    const safe = raw.normalize('NFC').replace(/[\x00-\x1f<>:"/\\|?*]/g, '_')
    let stem =
      Array.from(safe)
        .slice(0, 80)
        .join('')
        .trim()
        .replace(/[. ]+$/, '') || 'ImageStride'
    if (/^(con|aux|nul|prn|com\d|lpt\d)(\.|$)/i.test(stem)) stem = '_' + stem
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
  const names = useMemo(
    () => filenames(items, suffix, custom ? base : null, format === 'image/png' ? 'png' : 'jpg'),
    [items, suffix, custom, base, format],
  )
  const count = items.length
  const current = Math.min(index, count - 1)
  const photo = items[current]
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

  async function start() {
    if (job.current || !valid) return
    const batch = items
      .map(({ id }, i) => ({ id, name: names[i] }))
      .filter(({ id }) => !failed.length || failed.includes(id))
    if (!batch.length) return
    const controller = new AbortController()
    const { signal } = controller
    job.current = controller
    setError('')
    setMessage('')
    const success: string[] = []
    const skipped: string[] = []
    let firstError = ''
    try {
      const zip = batch.length > 1 ? archive() : null
      let single: Blob | undefined
      if (batch.length >= 65535) throw new Error('照片过多，请分批导出')
      for (const { id, name } of batch) {
        setProgress({ done: success.length + skipped.length, total: batch.length, name })
        await new Promise((resolve) => setTimeout(resolve, 0))
        if (signal.aborted) return
        let blob: Blob
        try {
          const canvas = await render(id, maxEdge)
          if (signal.aborted) return
          blob = await encode(canvas, format, quality)
        } catch (err) {
          skipped.push(id)
          firstError ||= name + ' · ' + (err instanceof Error ? err.message : '处理失败')
          continue
        }
        if (signal.aborted) return
        if (zip) zip.add(name, new Uint8Array(await blob.arrayBuffer()))
        else single = blob
        success.push(id)
      }
      if (signal.aborted) return
      if (success.length) {
        if (zip) download(zip.finish(), 'ImageStride_' + success.length + '张.zip')
        else if (single) download(single, batch[0].name)
        onExported(success)
      }
      setFailed(skipped)
      if (skipped.length) {
        const summary = success.length ? success.length + ' 张已发起下载，' : ''
        setError(summary + skipped.length + ' 张失败。' + firstError)
      } else {
        setDone(true)
        setMessage('已发起下载，请在浏览器下载列表中查看')
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '无法导出，请重试')
    } finally {
      if (job.current === controller) {
        if (signal.aborted) setMessage('导出已取消')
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
          <div className="ex-filename" title={names[current]}>
            {names[current]}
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
              {message || (count > 1 ? '打包为 ZIP，下载到本机' : '通过浏览器下载到本机')}
            </span>
          )}
        </div>
        {!done && (
          <button className="ex-secondary" disabled={stopping} onClick={closeOrCancel}>
            {progress ? '取消导出' : '取消'}
          </button>
        )}
        {!progress && (
          <button className="ex-primary" disabled={!valid} onClick={done ? onClose : start}>
            {done ? '完成' : failed.length ? '重试失败项' : '导出 ' + count + ' 张'}
          </button>
        )}
      </footer>
    </dialog>
  )
}
