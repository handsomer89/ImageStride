import { proofBitmap } from '../../engine/precision/display'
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

function Inspector({ file, name, quality, look, close }: Props & { close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const viewport = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const drag = useRef<{ id: number; start: Point; origin: Point } | null>(null)
  const [bitmap, setBitmap] = useState<ImageBitmap | null>()
  const [view, measure] = useState({ width: 1, height: 1, dpr: 1 })
  const [center, setCenter] = useState<Point | null>(null)
  const { width, height, blob } = file
  const png = blob.type === 'image/png'
  const tiff = blob.type === 'image/tiff'

  useLayoutEffect(() => {
    const node = dialog.current!
    const area = viewport.current!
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
      node.close()
    }
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    let disposed = false
    let decoded: ImageBitmap | undefined
    const surface = canvas.current!
    // Decode the actual compressed bytes, never the catalog thumbnail or
    // uncompressed renderer cache. No URL or second full-size canvas is needed.
    proofBitmap({ blob, width, height }, controller.signal).then(
      (image) => {
        if (disposed || image.width !== width || image.height !== height) {
          image.close()
          if (!disposed) setBitmap(null)
          return
        }
        decoded = image
        setBitmap(image)
      },
      () => {
        if (!disposed) setBitmap(null)
      },
    )
    return () => {
      disposed = true
      controller.abort()
      decoded?.close()
      surface.width = surface.height = 1
    }
  }, [blob, width, height])

  // Work in display device pixels, including under Windows fractional scaling.
  // 100% reads an integral window, 1 file pixel per backing-store pixel.
  const fit = Math.min(view.width / width, view.height / height)
  const w = center ? Math.min(width, view.width) : Math.max(1, Math.round(width * fit))
  const h = center ? Math.min(height, view.height) : Math.max(1, Math.round(height * fit))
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
      setBitmap(null)
      return
    }
    ctx.clearRect(0, 0, w, h)
    ctx.imageSmoothingEnabled = !actual
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(bitmap, left, top, actual ? w : width, actual ? h : height, 0, 0, w, h)
  }, [bitmap, left, top, actual, w, h, width, height])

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
        {bitmap === undefined && <span role="status">{tr('正在读取成片…')}</span>}
        {bitmap === null && <span role="alert">{tr('无法放大此成片。请返回导出设置后重试。')}</span>}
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
