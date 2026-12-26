import { useLayoutEffect, useRef, useState, type PointerEvent } from 'react'
import { createPortal } from 'react-dom'
import { ChevronsLeftRight, Crosshair, LoaderCircle, ScanSearch, X } from 'lucide-react'
import './detail-review.css'

type Rect = { x: number; y: number; w: number; h: number }
type Props = {
  image: HTMLCanvasElement
  // The normalized rectangle covers the entire supplied canvas, including context.
  run: (source: HTMLCanvasElement, signal: AbortSignal, region: Rect) => Promise<HTMLCanvasElement>
  onClose: () => void
}
const size = 216
const context = 34
const clamp = (x: number, max: number) => Math.min(max, Math.max(0, x))

function select(image: HTMLCanvasElement, x = image.width / 2, y = image.height / 2): Rect {
  const w = Math.min(image.width, size)
  const h = Math.min(image.height, size)
  return {
    x: clamp(Math.round(x - w / 2), image.width - w),
    y: clamp(Math.round(y - h / 2), image.height - h),
    w,
    h,
  }
}

// Keep the network's full receptive field. The visible pixels then use the
// same neighbours as the full-size export, even next to the edge of a photo.
function expand(image: HTMLCanvasElement, box: Rect) {
  const x = Math.max(0, box.x - context)
  const y = Math.max(0, box.y - context)
  const w = Math.min(image.width, box.x + box.w + context) - x
  const h = Math.min(image.height, box.y + box.h + context) - y
  return { x, y, w, h }
}

function cut(image: HTMLCanvasElement, { x, y, w, h }: Rect) {
  const crop = document.createElement('canvas')
  crop.width = w
  crop.height = h
  crop.getContext('2d')!.drawImage(image, x, y, w, h, 0, 0, w, h)
  return crop
}

// Match the exporter's quarter-pixel Catmull-Rom phases. Browser drawImage
// filtering varies by GPU and would make the baseline device-dependent.
function bicubic(image: HTMLCanvasElement, box: Rect, canvas: HTMLCanvasElement) {
  const area = expand(image, box)
  const src = new Float32Array(cut(image, area).getContext('2d')!.getImageData(0, 0, area.w, area.h).data)
  // Interpolate premultiplied color to avoid dark halos on cutouts.
  for (let i = 0; i < src.length; i += 4) {
    if (src[i + 3] !== 255) for (let c = 0; c < 3; c++) src[i + c] *= src[i + 3] / 255
  }
  const target = canvas.getContext('2d')!
  const width = box.w * 2,
    height = box.h * 2
  const output = target.createImageData(width, height)
  const row = new Float32Array(area.h * width * 4)
  function sample(data: Float32Array, start: number, i: number, n: number, stride: number) {
    const p = i >> 1,
      d = i % 2 ? 1 : -1
    return (
      (-9 * data[start + clamp(p - d, n - 1) * stride] +
        111 * data[start + p * stride] +
        29 * data[start + clamp(p + d, n - 1) * stride] -
        3 * data[start + clamp(p + 2 * d, n - 1) * stride]) /
      128
    )
  }
  const dx = 2 * (box.x - area.x),
    dy = 2 * (box.y - area.y)
  for (let y = 0; y < area.h; y++)
    for (let x = 0; x < width; x++)
      for (let k = 0; k < 4; k++) {
        row[(y * width + x) * 4 + k] = sample(src, y * area.w * 4 + k, dx + x, area.w, 4)
      }
  for (let y = 0; y < height; y++)
    for (let k = 0; k < width * 4; k += 4) {
      const i = y * width * 4 + k
      const alpha = sample(row, k + 3, dy + y, area.h, width * 4)
      output.data[i + 3] = alpha
      if (output.data[i + 3])
        for (let c = 0; c < 3; c++) {
          output.data[i + c] = sample(row, k + c, dy + y, area.h, width * 4) * (255 / alpha)
        }
    }
  target.putImageData(output, 0, 0)
}

export default function DetailReview({ image, run, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const thumbnail = useRef<HTMLCanvasElement>(null)
  const before = useRef<HTMLCanvasElement>(null)
  const after = useRef<HTMLCanvasElement>(null)
  const job = useRef<AbortController | null>(null)
  const drag = useRef<{ id: number; x: number; y: number; dx: number; dy: number } | null>(null)
  const [box, setBox] = useState(() => select(image))
  const [split, setSplit] = useState(50)
  const [stage, setStage] = useState<'idle' | 'pending' | 'ready'>('idle')
  const [error, setError] = useState('')
  const ready = stage === 'ready',
    pending = stage === 'pending'
  const scale = Math.min(220 / image.width, 272 / image.height)
  const width = box.w * 2,
    height = box.h * 2

  function stop() {
    job.current?.abort()
    job.current = null
    setStage('idle')
    setError('')
  }
  function close() {
    stop()
    onClose()
  }

  useLayoutEffect(() => {
    const node = dialog.current!
    node.showModal()
    return () => {
      job.current?.abort()
      node.close()
    }
  }, [])
  useLayoutEffect(() => {
    stop()
    setBox(select(image))
    const preview = thumbnail.current!
    const ctx = preview.getContext('2d')!
    ctx.imageSmoothingQuality = 'high'
    ctx.clearRect(0, 0, preview.width, preview.height)
    ctx.drawImage(image, 0, 0, preview.width, preview.height)
  }, [image])
  useLayoutEffect(() => {
    try {
      bicubic(image, box, before.current!)
    } catch {
      setError('无法读取选区，请重新选择照片')
    }
  }, [image, box])

  async function preview(selection: Rect) {
    stop()
    const controller = new AbortController()
    job.current = controller
    setStage('pending')
    try {
      const { x, y, w, h } = expand(image, selection)
      const crop = cut(image, { x, y, w, h })
      const result = await run(crop, controller.signal, {
        x: x / image.width,
        y: y / image.height,
        w: w / image.width,
        h: h / image.height,
      })
      if (controller.signal.aborted) return
      if (result.width !== w * 2 || result.height !== h * 2) throw Error('预览尺寸有误，请重新计算')
      const ctx = after.current!.getContext('2d')!
      ctx.clearRect(0, 0, width, height)
      ctx.drawImage(result, 2 * (selection.x - x), 2 * (selection.y - y), width, height, 0, 0, width, height)
      setStage('ready')
    } catch (reason) {
      if (controller.signal.aborted) return
      setStage('idle')
      setError(reason instanceof Error ? reason.message : '预览失败，请重试')
    } finally {
      if (job.current === controller) job.current = null
    }
  }

  function point(event: PointerEvent) {
    const bounds = thumbnail.current!.getBoundingClientRect()
    return {
      x: ((event.clientX - bounds.left) * image.width) / bounds.width,
      y: ((event.clientY - bounds.top) * image.height) / bounds.height,
    }
  }
  function move(event: PointerEvent, finish = false) {
    const active = drag.current
    if (!active || active.id !== event.pointerId) return
    const { x, y } = point(event)
    const click = finish && Math.hypot(event.clientX - active.x, event.clientY - active.y) < 3
    const next = click ? select(image, x, y) : select(image, x - active.dx, y - active.dy)
    if (next.x !== box.x || next.y !== box.y) setBox(next)
    if (finish) {
      drag.current = null
      void preview(next)
    }
  }
  function pan(event: PointerEvent<HTMLButtonElement>) {
    if (!event.isPrimary || event.button !== 0) return
    const { x, y } = point(event)
    if (x < 0 || x > image.width || y < 0 || y > image.height) return
    stop()
    const dx = x - (box.x + box.w / 2),
      dy = y - (box.y + box.h / 2)
    const inside = Math.abs(dx) <= box.w / 2 && Math.abs(dy) <= box.h / 2
    drag.current = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      dx: inside ? dx : 0,
      dy: inside ? dy : 0,
    }
    event.currentTarget.setPointerCapture(event.pointerId)
    move(event)
  }
  function slide(event: PointerEvent<HTMLDivElement>) {
    const rect = event.currentTarget.getBoundingClientRect()
    setSplit(clamp((100 * (event.clientX - rect.left)) / rect.width, 100))
  }
  return createPortal(
    <dialog
      ref={dialog}
      className="detail-review"
      aria-label="高清细节对比"
      onCancel={(event) => {
        event.preventDefault()
        event.stopPropagation()
        close()
      }}
      onKeyDown={(event) => event.stopPropagation()}
      onKeyUp={(event) => event.stopPropagation()}
    >
      <header>
        <ScanSearch size={17} />
        <strong>高清细节对比</strong>
        <span>AI 超清 · 2 倍</span>
        <button type="button" aria-label="关闭高清细节对比" onClick={close}>
          <X size={17} />
        </button>
      </header>
      <div className="dr-body">
        <section className="dr-nav" aria-label="选取预览区域">
          <div className="dr-heading">
            选择局部
            <button
              type="button"
              onClick={() => {
                stop()
                setBox(select(image))
              }}
            >
              <Crosshair size={14} />
              居中
            </button>
          </div>
          <button
            type="button"
            className="dr-map"
            aria-label="预览选区，方向键移动，回车预览"
            onPointerDown={pan}
            onPointerMove={(event) => move(event)}
            onPointerUp={(event) => move(event, true)}
            onPointerCancel={() => {
              drag.current = null
            }}
            onLostPointerCapture={() => {
              drag.current = null
            }}
            onClick={(event) => {
              if (event.detail === 0) void preview(box)
            }}
            onKeyDown={(event) => {
              const d = event.shiftKey ? 32 : 4
              const dx = event.key === 'ArrowLeft' ? -d : event.key === 'ArrowRight' ? d : 0
              const dy = event.key === 'ArrowUp' ? -d : event.key === 'ArrowDown' ? d : 0
              if (!dx && !dy) return
              event.preventDefault()
              stop()
              setBox(select(image, box.x + box.w / 2 + dx, box.y + box.h / 2 + dy))
            }}
          >
            <span
              style={{ width: Math.max(1, image.width * scale), height: Math.max(1, image.height * scale) }}
            >
              <canvas
                ref={thumbnail}
                width={Math.max(1, Math.round(image.width * scale * 2))}
                height={Math.max(1, Math.round(image.height * scale * 2))}
              />
              <i
                style={{
                  left: (box.x / image.width) * 100 + '%',
                  top: (box.y / image.height) * 100 + '%',
                  width: (box.w / image.width) * 100 + '%',
                  height: (box.h / image.height) * 100 + '%',
                }}
              />
            </span>
          </button>
          <div className="dr-meta">
            <span>原图</span>
            {image.width} × {image.height} px
          </div>
          <div className="dr-meta">
            <span>选区</span>
            {box.w} × {box.h} px
          </div>
          <p>点击缩略图或拖动选框，松开后计算该区域的超清效果。</p>
        </section>
        <section className="dr-stage" aria-label="局部二倍预览" aria-busy={pending}>
          <div className="dr-pair" style={{ width, height }}>
            <canvas
              ref={before}
              width={width}
              height={height}
              aria-label="双三次插值"
              style={{ clipPath: ready ? 'inset(0 ' + (100 - split) + '% 0 0)' : undefined }}
            />
            <canvas
              ref={after}
              width={width}
              height={height}
              aria-label="AI 超清"
              hidden={!ready}
              style={{ clipPath: 'inset(0 0 0 ' + split + '%)' }}
            />
            {ready && (
              <div
                role="slider"
                tabIndex={0}
                className="dr-slider"
                aria-label="对比位置"
                aria-valuenow={Math.round(split)}
                aria-valuemin={0}
                aria-valuemax={100}
                onPointerDown={(event) => {
                  if (!event.isPrimary || event.button !== 0) return
                  event.currentTarget.setPointerCapture(event.pointerId)
                  slide(event)
                }}
                onPointerMove={(event) => {
                  if (event.currentTarget.hasPointerCapture(event.pointerId)) slide(event)
                }}
                onDoubleClick={() => setSplit(50)}
                onKeyDown={(event) => {
                  const to = { ArrowLeft: split - 2, ArrowRight: split + 2, Home: 0, End: 100 }[event.key]
                  if (to === undefined) return
                  event.preventDefault()
                  setSplit(clamp(to, 100))
                }}
              >
                <i style={{ left: split + '%' }}>
                  <ChevronsLeftRight size={19} />
                </i>
              </div>
            )}
          </div>
          {(!ready || split > 15) && <span className="dr-tag">双三次</span>}
          {ready && split < 85 && <span className="dr-tag dr-ai">AI 超清</span>}
          {pending && (
            <span className="dr-wait">
              <LoaderCircle size={16} />
              本机处理中…
            </span>
          )}
        </section>
      </div>
      <footer>
        <span role={error ? 'alert' : 'status'} title={error}>
          {error ||
            (ready
              ? '左右拖动分隔线比较，双击恢复居中'
              : pending
                ? '正在计算选区，请稍候…'
                : '仅预览所选局部，不修改原图')}
        </span>
        {ready ? (
          <button type="button" className="dr-primary" onClick={close}>
            完成
          </button>
        ) : (
          <button type="button" className="dr-primary" onClick={pending ? stop : () => void preview(box)}>
            {pending ? '取消预览' : error ? '重试' : '预览选区'}
          </button>
        )}
      </footer>
    </dialog>,
    document.body,
  )
}
