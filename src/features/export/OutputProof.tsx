import { decodeProof, type Proof } from '../../engine/precision/decode'
import { tr } from '../../i18n/index'
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { Maximize, ScanSearch, X, ZoomIn } from 'lucide-react'
import type { EncodedPhoto } from './encodeOutput'
import { fileSize } from './jpegLimit'
import './output-proof.css'

type Props = { file: EncodedPhoto; name: string; quality: number; look?: string }
type Point = { x: number; y: number }
const clamp = (n: number, limit: number) => Math.max(0, Math.min(n, limit))

// The inspector lives only as long as its exact proof. Changing the active
// photo, dimensions, settings or preset unmounts it along with the thumbnail.
export default function OutputProof(props: Props & { disabled: boolean }) {
  const [open, inspect] = useState(false)
  return (
    <>
      <EncodedThumbnail file={props.file} paused={open} />
      <button
        type="button"
        className="ex-proof-open"
        aria-label={tr('放大检查')}
        aria-haspopup="dialog"
        title={tr('查看本张已编码的成片')}
        disabled={props.disabled}
        onClick={() => inspect(true)}
      >
        <span>
          <ZoomIn size={15} />
          {tr('放大检查')}
        </span>
      </button>
      {open && <Inspector {...props} close={() => inspect(false)} />}
    </>
  )
}

// Opening the inspector cancels an unfinished thumbnail decode. A ready
// thumbnail survives the round trip without retaining its ImageBitmap.
function EncodedThumbnail({ file, paused }: { file: EncodedPhoto; paused: boolean }) {
  const [loaded, setLoaded] = useState<Blob | null>()
  const ready = loaded === file.blob
  const png = file.blob.type === 'image/png'
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    if (paused || ready) return
    const controller = new AbortController()
    const { signal } = controller
    decodeProof(file, signal, { mode: 'fit', edge: 640 }).then(({ bitmap }) => {
      try {
        if (signal.aborted) return
        const canvas = ref.current!
        canvas.width = bitmap.width
        canvas.height = bitmap.height
        canvas.getContext('2d')!.drawImage(bitmap, 0, 0)
        setLoaded(file.blob)
      } finally { bitmap.close() }
    }).catch(() => { if (!signal.aborted) setLoaded(null) })
    return () => controller.abort()
  }, [file, paused, ready])
  return (
    <>
      <canvas
        ref={ref}
        hidden={!ready}
        className={png ? 'ex-png-thumbnail' : 'ex-jpeg-thumbnail'}
        aria-label={tr(file.blob.type === 'image/tiff' ? 'TIFF 成片预览'
          : png ? 'PNG 成片预览' : file.quality ? 'JPEG 试算预览' : 'JPEG 成片预览')}
      />
      {loaded === null && <small role="alert" className="ex-look-thumb">{tr('预览读取失败，当前为缩略图')}</small>}
    </>
  )
}

// A resize may change the linear-light reduction, never the full-size
// pixels. Keep the latter alive for immediate panning and 100% inspection.
function useProof(file: EncodedPhoto, edge: number) {
  const [proof, setProof] = useState<Proof | null>()
  const bitmap = proof?.bitmap
  const fit = proof?.fit
  useLayoutEffect(() => () => bitmap?.close(), [bitmap])
  useLayoutEffect(() => () => fit?.close(), [fit])
  useEffect(() => {
    if (!edge || proof === null) return
    if (bitmap && edge >= Math.max(file.width, file.height)) return
    if (fit && edge === Math.max(fit.width, fit.height)) return
    const controller = new AbortController()
    const { signal } = controller
    const load = () => decodeProof(file, signal, { mode: bitmap ? 'fit' : 'inspect', edge }).then(next => {
      if (signal.aborted) {
        next.bitmap.close()
        next.fit?.close()
      } else setProof(bitmap ? { bitmap, fit: next.bitmap } : next)
    }, () => { if (!signal.aborted) setProof(null) })
    const timer = bitmap ? window.setTimeout(load, 150) : undefined
    if (!bitmap) void load()
    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [file, edge, proof])
  return { proof, setProof }
}

function Inspector({ file, name, quality, look, close }: Props & { close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const viewport = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const drag = useRef<{ id: number; start: Point; origin: Point } | null>(null)
  const [view, measure] = useState({ width: 0, height: 0, dpr: 1 })
  const [center, setCenter] = useState<Point | null>(null)
  const { width, height, blob } = file
  const png = blob.type === 'image/png'
  const tiff = blob.type === 'image/tiff'

  useLayoutEffect(() => {
    const node = dialog.current!
    const area = viewport.current!
    const surface = canvas.current!
    node.showModal()
    area.focus({ preventScroll: true })
    const resize = () => {
      const box = area.getBoundingClientRect()
      const dpr = window.devicePixelRatio || 1
      measure({
        width: Math.max(1, Math.round(box.width * dpr)),
        height: Math.max(1, Math.round(box.height * dpr)),
        dpr,
      })
      drag.current = null
    }
    const observer = new ResizeObserver(resize)
    observer.observe(area)
    window.addEventListener('resize', resize)
    resize()
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', resize)
      surface.width = surface.height = 1
      node.close()
    }
  }, [])

  // Both the decoder and the canvas use the same rounded device pixels.
  // Moving between fit and 100% reuses both images without a second decode.
  const fit = Math.min(view.width / width, view.height / height)
  const w = center ? Math.min(width, view.width) : Math.max(1, Math.round(width * fit))
  const h = center ? Math.min(height, view.height) : Math.max(1, Math.round(height * fit))
  const edge = file.backend && !center ? Math.max(w, h) : Math.max(width, height)
  const { proof, setProof } = useProof(file, view.width ? edge : 0)
  const bitmap = proof?.bitmap
  const left = center ? clamp(Math.round(center.x - w / 2), width - w) : 0
  const top = center ? clamp(Math.round(center.y - h / 2), height - h) : 0
  const actual = !!center
  const canPan = actual && (width > w || height > h)
  useLayoutEffect(() => {
    if (!bitmap) return
    const surface = canvas.current!
    if (surface.width !== w) surface.width = w
    if (surface.height !== h) surface.height = h
    const ctx = surface.getContext('2d')
    if (!ctx) {
      setProof(null)
      return
    }
    ctx.clearRect(0, 0, w, h)
    ctx.imageSmoothingEnabled = !actual
    ctx.imageSmoothingQuality = 'high'
    if (actual) ctx.drawImage(bitmap, left, top, w, h, 0, 0, w, h)
    else ctx.drawImage(proof?.fit && proof.fit.width === w && proof.fit.height === h ? proof.fit : bitmap, 0, 0, w, h)
  }, [proof, bitmap, left, top, actual, w, h])

  function pan(x: number, y: number) {
    setCenter({ x: clamp(x, width - w) + w / 2, y: clamp(y, height - h) + h / 2 })
  }
  function zoom(point: Point | null) {
    drag.current = null
    setCenter(point)
  }
  function keys(event: KeyboardEvent<HTMLDialogElement>) {
    event.stopPropagation()
    if (!bitmap || event.altKey || event.ctrlKey || event.metaKey || event.nativeEvent.isComposing) return
    const step = event.shiftKey ? 192 : 48
    switch (event.key) {
      case '0':
        zoom(null)
        break
      case '1':
        zoom(center ?? { x: width / 2, y: height / 2 })
        break
      case 'Home':
        zoom({ x: width / 2, y: height / 2 })
        break
      case 'ArrowLeft':
        if (canPan) pan(left - step, top)
        break
      case 'ArrowRight':
        if (canPan) pan(left + step, top)
        break
      case 'ArrowUp':
        if (canPan) pan(left, top - step)
        break
      case 'ArrowDown':
        if (canPan) pan(left, top + step)
        break
      default:
        return
    }
    event.preventDefault()
  }

  return createPortal(
    <dialog
      ref={dialog}
      className="ep-dialog"
      aria-label={tr('成片检查')}
      onKeyDown={keys}
      onKeyUp={(event) => event.stopPropagation()}
      onCancel={(event) => {
        event.stopPropagation()
        event.preventDefault()
        close()
      }}
    >
      <header>
        <ScanSearch size={17} />
        <strong>{tr('成片检查')}</strong>
        <span className="ep-file" title={name}>
          {name}
        </span>
        <span className="ep-spec" title={tr('{0} 字节', blob.size)}>
          {width} × {height} px · {tiff ? 'TIFF 16' : png ? (file.backend ? 'PNG 16' : 'PNG') : 'JPEG ' + (file.quality ?? quality) + '%'} ·{' '}
          {fileSize(blob.size)}
        </span>
        <button type="button" aria-label={tr('关闭成片检查')} title={tr('返回导出设置（Esc）')} onClick={close}>
          <X size={17} />
        </button>
      </header>
      <div ref={viewport} className="ep-viewport" role="region" aria-label={tr('检查成片细节')} tabIndex={0}>
        <canvas
          ref={canvas}
          hidden={!bitmap}
          width={w}
          height={h}
          aria-label={tiff ? tr('TIFF 成片') : png ? tr('PNG 成片') : tr('JPEG 成片')}
          data-actual={actual}
          data-pan={canPan}
          className={png ? 'is-png' : undefined}
          style={{
            width: w / view.dpr,
            height: h / view.dpr,
            left: Math.round((view.width - w) / 2) / view.dpr,
            top: Math.round((view.height - h) / 2) / view.dpr,
          }}
          onDoubleClick={(event) => {
            const box = event.currentTarget.getBoundingClientRect()
            zoom(
              actual
                ? null
                : {
                    x: ((event.clientX - box.left) * width) / box.width,
                    y: ((event.clientY - box.top) * height) / box.height,
                  },
            )
          }}
          onPointerDown={(event) => {
            if (!canPan || !event.isPrimary || event.button !== 0) return
            drag.current = {
              id: event.pointerId,
              start: { x: event.clientX, y: event.clientY },
              origin: { x: left, y: top },
            }
            event.currentTarget.setPointerCapture(event.pointerId)
          }}
          onPointerMove={(event) => {
            const move = drag.current
            if (!move || move.id !== event.pointerId) return
            pan(
              move.origin.x - (event.clientX - move.start.x) * view.dpr,
              move.origin.y - (event.clientY - move.start.y) * view.dpr,
            )
          }}
          onPointerUp={() => {
            drag.current = null
          }}
          onPointerCancel={() => {
            drag.current = null
          }}
          onLostPointerCapture={() => {
            drag.current = null
          }}
        />
        {proof === undefined && <span role="status">{tr('正在读取成片…')}</span>}
        {proof === null && <span role="alert">{tr('无法放大此成片。请返回导出设置后重试。')}</span>}
      </div>
      <footer>
        <div className="ep-zoom" role="group" aria-label={tr('查看比例')}>
          <button
            type="button"
            aria-label={tr('适应窗口')}
            aria-keyshortcuts="0"
            title={tr('适应窗口（0）')}
            disabled={!bitmap}
            aria-pressed={!actual}
            onClick={() => zoom(null)}
          >
            <Maximize size={14} />
            {tr('适应')}
          </button>
          <button
            type="button"
            aria-keyshortcuts="1"
            title={tr('成片 1 像素对应屏幕 1 像素（1）')}
            disabled={!bitmap}
            aria-pressed={actual}
            onClick={() => zoom(center ?? { x: width / 2, y: height / 2 })}
          >
            100%
          </button>
        </div>
        <span className="ep-help">
          {actual ? (canPan ? tr('拖动或方向键平移 · 双击适应') : tr('实际像素 · 双击适应')) : tr('双击局部查看实际像素')}
        </span>
        <span className="ep-look" title={look}>
          {look ?? tr('按当前编辑')}
        </span>
        <button type="button" className="ep-back" onClick={close}>
          {tr('返回导出')}
        </button>
      </footer>
    </dialog>,
    document.body,
  )
}
