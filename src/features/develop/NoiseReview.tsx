import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from 'react'
import { createPortal } from 'react-dom'
import {
  ChevronsLeftRight,
  Columns2,
  Crosshair,
  Eye,
  Focus,
  LoaderCircle,
  SquareSplitHorizontal,
  X,
} from 'lucide-react'
import type { Photo } from '../../core/model'
import { sourceFor } from '../../engine/render'
import { classicNoise } from '../../engine/develop/meter'
import { developKeys, type DevelopSettings } from '../../engine/develop/settings'
import type { NetworkReview } from '../../engine/develop/neural'
import './noise-review.css'

type Props = {
  photo: Photo
  settings: DevelopSettings
  render: (
    input: ImageData,
    settings: DevelopSettings,
    signal: AbortSignal,
    region?: NetworkReview,
  ) => Promise<ImageData>
  controls: ReactNode
  onClose: () => void
  onApply: () => void
}
type Point = { x: number; y: number }
type Rect = Point & { w: number; h: number }
type Viewport = { width: number; height: number; dpr: number }
type Drag = Point & { id: number; map: boolean; dx: number; dy: number; start: Point }
type Tile = { classic?: ImageData; key: string; area: string; pixels: ImageData; offset: Point }
type Stage = 'reading' | 'queued' | 'rendering' | 'ready' | 'error'
const halo = 64
const clamp = (n: number, max: number) => Math.max(0, Math.min(max, n))

// Limit model work to a bounded, unscaled source rectangle. Rendering at a
// high-DPI 100% uses one display pixel per source pixel, 200% uses two.
function selection(
  image: HTMLCanvasElement,
  view: Viewport,
  zoom: number,
  side: boolean,
  focus: Point | null,
): Rect {
  const { width, height } = image
  const factor = view.dpr / zoom
  const w = Math.max(
    1,
    Math.min(640, width, Math.floor((side ? (view.width - 12) / 2 : view.width) * factor)),
  )
  const h = Math.max(1, Math.min(512, height, Math.floor(view.height * factor)))
  return {
    x: clamp(Math.round((focus?.x ?? width / 2) - w / 2), width - w),
    y: clamp(Math.round((focus?.y ?? height / 2) - h / 2), height - h),
    w,
    h,
  }
}

function withContext(image: HTMLCanvasElement, box: Rect): Rect {
  const x = Math.max(0, box.x - halo),
    y = Math.max(0, box.y - halo)
  return {
    x,
    y,
    w: Math.min(image.width, box.x + box.w + halo) - x,
    h: Math.min(image.height, box.y + box.h + halo) - y,
  }
}

function read(image: HTMLCanvasElement, box: Rect) {
  const ctx = image.getContext('2d', { willReadFrequently: true })
  if (!ctx) throw Error('原片无法读取，请检查图像尺寸和内存。')
  return ctx.getImageData(box.x, box.y, box.w, box.h)
}

// A display-only diagnostic. Neither output pixels nor raw files are touched.
function residual(image: HTMLCanvasElement, box: Rect, tile: Tile) {
  const before = read(image, box)
  const src = tile.pixels
  const line = src.width
  for (let y = 0, j = 0; y < box.h; y++) {
    for (let x = 0, i = 4 * ((y + tile.offset.y) * line + tile.offset.x); x < box.w; x++, j += 4, i += 4) {
      for (let c = 0; c < 3; c++)
        before.data[j + c] = 4 * Math.abs((tile.classic?.data[i + c] ?? before.data[j + c]) - src.data[i + c])
    }
  }
  return before
}

function Review({ photo, settings, render, onApply, onClose, controls }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const area = useRef<HTMLDivElement>(null)
  const thumb = useRef<HTMLCanvasElement>(null)
  const before = useRef<HTMLCanvasElement>(null)
  const after = useRef<HTMLCanvasElement>(null)
  const drag = useRef<Drag | null>(null)
  const job = useRef<AbortController | null>(null)
  const original = useRef<Promise<HTMLCanvasElement> | null>(null)
  const variant = useRef<{ level: number; promise: Promise<HTMLCanvasElement> } | null>(null)
  const source = useRef(photo)
  const process = useRef(render)
  useLayoutEffect(() => {
    process.current = render
  }, [render])
  const [image, setImage] = useState<HTMLCanvasElement>()
  const [viewport, setViewport] = useState<Viewport>({ width: 0, height: 0, dpr: 1 })
  const [focus, center] = useState<Point | null>(null)
  const [zoom, setZoom] = useState(1)
  const [side, sideBySide] = useState(false)
  const [difference, setDifference] = useState(false)
  const [split, setSplit] = useState(50)
  const [held, hold] = useState(false)
  const [moving, setMoving] = useState(false)
  const [tile, setTile] = useState<Tile>()
  const [stage, setStage] = useState<Stage>('reading')
  const [error, setError] = useState('')
  const [retry, attempt] = useState(0)
  const [againstClassic, compareClassic] = useState(false)
  const useClassic = againstClassic && !!settings.neural
  const params = [useClassic, settings.model, ...developKeys.map((key) => settings[key])].join(',')
  const values = useMemo(() => ({ ...settings }), [params])
  const box = useMemo(
    () =>
      image && viewport.width && viewport.height ? selection(image, viewport, zoom, side, focus) : undefined,
    [image, viewport, zoom, side, focus],
  )
  const region = box ? [box.x, box.y, box.w, box.h].join(',') : ''
  const key = region + ';' + params
  const show = tile?.area === region && stage !== 'error'
  const fresh = tile?.key === key && stage === 'ready' && !moving
  const busy = stage !== 'ready' && stage !== 'error'
  const scale = image ? Math.min(212 / image.width, 106 / image.height) : 1
  const display = box
    ? { width: (box.w * zoom) / viewport.dpr, height: (box.h * zoom) / viewport.dpr }
    : undefined

  function leave(apply = false) {
    job.current?.abort()
    job.current = null
    if (apply) onApply()
    else onClose()
  }

  useLayoutEffect(() => {
    const node = dialog.current!,
      container = area.current!
    node.showModal()
    const measure = () => {
      const width = Math.floor(container.clientWidth),
        height = Math.floor(container.clientHeight)
      const dpr = window.devicePixelRatio || 1
      setViewport((old) =>
        old.width === width && old.height === height && old.dpr === dpr ? old : { width, height, dpr },
      )
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(container)
    const clear = () => hold(false)
    window.addEventListener('resize', measure)
    window.addEventListener('blur', clear)
    return () => {
      window.removeEventListener('resize', measure)
      window.removeEventListener('blur', clear)
      observer.disconnect()
      job.current?.abort()
      node.close()
    }
  }, [])

  useEffect(() => {
    if (image) return
    let alive = true
    setStage('reading')
    setError('')
    const p = source.current
    original.current ??= sourceFor({ ...p, edit: { ...p.edit, develop: undefined } })
    original.current
      .then((c) => {
        if (alive) setImage(c)
      })
      .catch(() => {
        original.current = null
        if (alive) {
          setStage('error')
          setError('无法读取原片，请检查文件是否仍在原位置。')
        }
      })
    return () => {
      alive = false
    }
  }, [retry, image])

  useLayoutEffect(() => {
    if (!image || !thumb.current) return
    const target = thumb.current
    const ctx = target.getContext('2d')!
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(image, 0, 0, target.width, target.height)
  }, [image, !!box])

  useLayoutEffect(() => {
    if (!image || !box || !before.current) return
    const left = before.current.getContext('2d')!
    left.clearRect(0, 0, box.w, box.h)
    if (!held && show && tile?.classic) left.putImageData(tile.classic, -tile.offset.x, -tile.offset.y)
    else left.drawImage(image, box.x, box.y, box.w, box.h, 0, 0, box.w, box.h)
  }, [image, region, tile, show, held])

  useLayoutEffect(() => {
    if (!image || !box || !show || !tile || !after.current) return
    const right = after.current.getContext('2d')!
    if (difference) right.putImageData(residual(image, box, tile), 0, 0)
    else right.putImageData(tile.pixels, -tile.offset.x, -tile.offset.y)
  }, [image, region, tile, difference, show])

  useEffect(() => {
    if (!image || !box) return
    setError('')
    if (tile?.key === key) {
      setStage('ready')
      return
    }
    setStage('queued')
    if (moving) return
    const controller = new AbortController()
    const { signal } = controller
    job.current = controller
    const timer = window.setTimeout(
      async () => {
        try {
          setStage('rendering')
          const p = source.current
          let full = image
          if (values.fbdd > 0 && p.raw) {
            // Keep exactly the unprocessed decode and one alternate FBDD
            // level. Finish the previous decode before starting another.
            if (variant.current && variant.current.level !== values.fbdd) {
              await variant.current.promise.catch(() => undefined)
              signal.throwIfAborted()
              variant.current = null
            }
            const entry = (variant.current ??= {
              level: values.fbdd,
              promise: sourceFor({ ...p, edit: { ...p.edit, develop: values } }),
            })
            try {
              full = await entry.promise
            } catch {
              if (variant.current === entry) variant.current = null
              throw Error('RAW 降噪解码失败，请切换档位后重试。')
            }
            signal.throwIfAborted()
          }
          if (full.width !== image.width || full.height !== image.height)
            throw Error('两次解码的画幅不同，请重新打开照片。')
          signal.throwIfAborted()
          const rect = withContext(full, box)
          const pixels = await process.current(read(full, rect), values, signal, { full, rect })
          signal.throwIfAborted()
          if (pixels.width !== rect.w || pixels.height !== rect.h) throw Error('返回的降噪区域尺寸错误。')
          let classic: ImageData | undefined
          if (useClassic) {
            const input = read(full, rect)
            const params = classicNoise(input, values, photo.camera?.iso)
            classic = await process.current(input, params, signal, { full, rect })
            signal.throwIfAborted()
          }
          setTile({ area: region, key, pixels, classic, offset: { x: box.x - rect.x, y: box.y - rect.y } })
          setStage('ready')
        } catch (error) {
          if (signal.aborted) return
          setStage('error')
          setError(error instanceof Error ? error.message : '处理失败，请重试。')
        } finally {
          if (job.current === controller) job.current = null
        }
      },
      values.neural ? 280 : 125,
    )
    return () => {
      window.clearTimeout(timer)
      if (job.current === controller) {
        controller.abort()
        job.current = null
      }
    }
  }, [image, key, moving, retry])

  function recenter() {
    center(null)
  }
  function location(e: PointerEvent<HTMLDivElement | HTMLButtonElement>) {
    const bounds = thumb.current!.getBoundingClientRect()
    return {
      x: ((e.clientX - bounds.left) * image!.width) / bounds.width,
      y: ((e.clientY - bounds.top) * image!.height) / bounds.height,
    }
  }
  function pan(e: PointerEvent<HTMLDivElement | HTMLButtonElement>, map: boolean) {
    if (!image || !box || !e.isPrimary || e.button !== 0 || drag.current) return
    const start = { x: box.x + box.w / 2, y: box.y + box.h / 2 }
    let dx = 0,
      dy = 0
    if (map) {
      const p = location(e)
      if (p.x < 0 || p.y < 0 || p.x > image.width || p.y > image.height) return
      const inside = Math.abs(p.x - start.x) <= box.w / 2 && Math.abs(p.y - start.y) <= box.h / 2
      if (inside) {
        dx = p.x - start.x
        dy = p.y - start.y
      } else center(p)
    }
    drag.current = { id: e.pointerId, map, x: e.clientX, y: e.clientY, dx, dy, start }
    e.currentTarget.setPointerCapture(e.pointerId)
    setMoving(true)
  }
  function move(e: PointerEvent<HTMLDivElement | HTMLButtonElement>, end = false) {
    const d = drag.current
    if (!d || d.id !== e.pointerId) return
    if (d.map) {
      const pos = location(e)
      const click = end && Math.hypot(e.clientX - d.x, e.clientY - d.y) < 3
      center(click ? pos : { x: pos.x - d.dx, y: pos.y - d.dy })
    } else {
      const ratio = viewport.dpr / zoom
      center({ x: d.start.x + (d.x - e.clientX) * ratio, y: d.start.y + (d.y - e.clientY) * ratio })
    }
    if (end) release(e)
  }
  function release(e: PointerEvent<HTMLDivElement | HTMLButtonElement>) {
    if (drag.current?.id === e.pointerId) {
      setMoving(false)
      drag.current = null
    }
  }
  function arrows(e: KeyboardEvent) {
    if (!box) return
    const step = e.shiftKey ? 48 : 8
    const dx = e.key === 'ArrowRight' ? step : e.key === 'ArrowLeft' ? -step : 0
    const dy = e.key === 'ArrowDown' ? step : e.key === 'ArrowUp' ? -step : 0
    if (dx || dy) {
      e.preventDefault()
      center({ x: box.x + box.w / 2 + dx, y: box.y + box.h / 2 + dy })
    } else if (e.key === 'Home') {
      e.preventDefault()
      recenter()
    }
  }
  function magnify(value: number) {
    if (box) center({ x: box.x + box.w / 2, y: box.y + box.h / 2 })
    setZoom(value)
  }
  function slide(event: PointerEvent<HTMLDivElement>) {
    const bounds = event.currentTarget.parentElement!.getBoundingClientRect()
    setSplit(clamp((100 * (event.clientX - bounds.left)) / bounds.width, 100))
  }
  const gesture = {
    onPointerMove: (e: PointerEvent<HTMLDivElement | HTMLButtonElement>) => move(e),
    onPointerUp: (e: PointerEvent<HTMLDivElement | HTMLButtonElement>) => move(e, true),
    onPointerCancel: release,
    onLostPointerCapture: release,
    onKeyDown: arrows,
  }
  const note =
    error ||
    (moving
      ? '松开后更新局部预览'
      : stage === 'reading'
        ? '正在读取原片…'
        : busy
          ? '正在更新选区…'
          : held
            ? '正在查看原片'
            : difference
              ? tile?.classic
                ? '显示经典与当前处理的差异 ×4。'
                : '显示原片与结果的像素差异 ×4，仅供检查。'
              : '拖动查看其他区域，按住空格查看原片。仅应用本次细节参数。')
  return (
    <dialog
      ref={dialog}
      className="noise-review"
      aria-label="降噪细节对比"
      onCancel={(event) => {
        event.preventDefault()
        event.stopPropagation()
        leave()
      }}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (
          e.key === ' ' &&
          !(e.target instanceof HTMLInputElement) &&
          !(e.target instanceof HTMLSelectElement)
        ) {
          e.preventDefault()
          hold(true)
        }
      }}
      onKeyUp={(e) => {
        e.stopPropagation()
        if (e.key === ' ') hold(false)
      }}
      onDragOver={(e) => {
        e.preventDefault()
        e.stopPropagation()
      }}
      onDrop={(e) => {
        e.preventDefault()
        e.stopPropagation()
      }}
    >
      <header className="nr-head">
        <Focus size={17} />
        <strong>降噪细节对比</strong>
        <span title={photo.name}>{photo.name}</span>
        {image && (
          <small>
            {image.width} × {image.height} px
          </small>
        )}
        <button type="button" aria-label="关闭降噪对比" onClick={() => leave()}>
          <X size={17} />
        </button>
      </header>
      <div className="nr-body">
        <section className="nr-main">
          <div className="nr-toolbar">
            <div className="nr-segment" role="group" aria-label="预览倍率">
              {[1, 2].map((n) => (
                <button type="button" key={n} aria-pressed={n === zoom} onClick={() => magnify(n)}>
                  {n * 100}%
                </button>
              ))}
            </div>
            <button type="button" onClick={recenter}>
              <Crosshair size={14} />
              居中
            </button>
            <div className="nr-segment" role="group" aria-label="比较方式">
              <button type="button" aria-pressed={!side} onClick={() => sideBySide(false)}>
                <SquareSplitHorizontal size={14} />
                滑动对比
              </button>
              <button type="button" aria-pressed={side} onClick={() => sideBySide(true)}>
                <Columns2 size={14} />
                并排对比
              </button>
            </div>
            <button
              type="button"
              aria-pressed={difference}
              title="查看四倍像素差异，不改变输出"
              onClick={() => setDifference((v) => !v)}
            >
              差异 ×4
            </button>
          </div>
          <div ref={area} className="nr-view" aria-busy={busy}>
            {image && box && (
              <div
                className={'nr-pair' + (side ? ' nr-side' : '')}
                role="group"
                aria-label="拖动查看原图局部"
                tabIndex={0}
                onPointerDown={(e) => pan(e, false)}
                {...gesture}
              >
                <div className="nr-picture" style={display}>
                  <canvas
                    ref={before}
                    width={box.w}
                    height={box.h}
                    aria-label="降噪前"
                    style={{
                      clipPath: side || held || !show ? undefined : 'inset(0 ' + (100 - split) + '% 0 0)',
                    }}
                  />
                  {(!show || side || held || split > 16) && (
                    <span>{held || !tile?.classic || !show ? '原片' : '经典降噪'}</span>
                  )}
                </div>
                <div className="nr-picture nr-result" style={display}>
                  <canvas
                    ref={after}
                    width={box.w}
                    height={box.h}
                    aria-label="降噪后"
                    hidden={!show || held}
                    style={{ clipPath: side ? undefined : 'inset(0 0 0 ' + split + '%)' }}
                  />
                  {side && held && <Original image={image} box={box} />}
                  {((side && held) || (show && (side || (!held && split < 84)))) && (
                    <span>
                      {held
                        ? '原片'
                        : !fresh
                          ? '上次结果'
                          : difference
                            ? '差异 ×4'
                            : tile?.classic
                              ? settings.luminance || settings.colorNoise
                                ? '混合降噪'
                                : 'AI 降噪'
                              : '降噪后'}
                    </span>
                  )}
                </div>
                {!side && show && !held && (
                  <div
                    className="nr-divider"
                    role="slider"
                    tabIndex={0}
                    aria-label="降噪对比位置"
                    aria-valuenow={Math.round(split)}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    style={{ left: split + '%' }}
                    onPointerDown={(e) => {
                      e.stopPropagation()
                      if (!e.isPrimary || e.button !== 0) return
                      e.currentTarget.setPointerCapture(e.pointerId)
                      slide(e)
                    }}
                    onPointerMove={(e) => {
                      if (e.currentTarget.hasPointerCapture(e.pointerId)) slide(e)
                    }}
                    onDoubleClick={() => setSplit(50)}
                    onKeyDown={(e) => {
                      const position = { ArrowLeft: split - 2, ArrowRight: split + 2, Home: 0, End: 100 }[
                        e.key
                      ]
                      e.stopPropagation()
                      if (position === undefined) return
                      e.preventDefault()
                      setSplit(clamp(position, 100))
                    }}
                  >
                    <i>
                      <ChevronsLeftRight size={18} />
                    </i>
                  </div>
                )}
              </div>
            )}
            {busy && !moving && (
              <span className="nr-pending">
                <LoaderCircle size={14} />
                {stage === 'reading' ? '读取原片' : '局部处理中'}
              </span>
            )}
          </div>
          <div className="nr-nav">
            <button
              type="button"
              className="nr-map"
              aria-label="选择降噪预览区域"
              disabled={!image}
              title="点击重定位，拖动选框或用方向键平移"
              onPointerDown={(e) => pan(e, true)}
              {...gesture}
            >
              {image && box && (
                <span
                  style={{
                    width: Math.max(1, image.width * scale),
                    height: Math.max(1, image.height * scale),
                  }}
                >
                  <canvas
                    ref={thumb}
                    width={Math.max(1, Math.round(image.width * scale * 2))}
                    height={Math.max(1, Math.round(image.height * scale * 2))}
                  />
                  <i
                    style={{
                      left: (box.x * 100) / image.width + '%',
                      top: (box.y * 100) / image.height + '%',
                      width: (box.w * 100) / image.width + '%',
                      height: (box.h * 100) / image.height + '%',
                    }}
                  />
                </span>
              )}
            </button>
            <div>
              <b>选取局部</b>
              {box && (
                <span>
                  {box.w} × {box.h} px
                </span>
              )}
              <p>
                点击缩略图或拖动选框查看噪点、细纹与边缘。
                <br />
                按原片分辨率检查，不叠加调色、人像或裁剪。
              </p>
            </div>
            <button
              type="button"
              className="nr-hold"
              aria-pressed={held}
              onPointerDown={(e) => {
                if (e.button !== 0 || !e.isPrimary) return
                e.currentTarget.setPointerCapture(e.pointerId)
                hold(true)
              }}
              onPointerUp={() => hold(false)}
              onLostPointerCapture={() => hold(false)}
              onPointerCancel={() => hold(false)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') hold(true)
              }}
              onKeyUp={(e) => {
                if (e.key === 'Enter') hold(false)
              }}
              onBlur={() => hold(false)}
            >
              <Eye size={14} />
              按住原图
            </button>
          </div>
        </section>
        <aside className="nr-controls" aria-label="降噪预览参数">
          {settings.neural > 0 && (
            <label className="nr-classic">
              <input
                type="checkbox"
                checked={useClassic}
                onChange={(e) => compareClassic(e.target.checked)}
              />
              与经典对比
            </label>
          )}
          {controls}
        </aside>
      </div>
      <footer className="nr-foot">
        <span role={error ? 'alert' : 'status'} title={note}>
          {note}
        </span>
        {error && (
          <button type="button" onClick={() => attempt((n) => n + 1)}>
            重试
          </button>
        )}
        <button type="button" onClick={() => leave()}>
          取消
        </button>
        <button type="button" className="primary" disabled={!fresh} onClick={() => leave(true)}>
          应用
        </button>
      </footer>
    </dialog>
  )
}

function Original({ image, box }: { image: HTMLCanvasElement; box: Rect }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  useLayoutEffect(() => {
    const ctx = canvas.current!.getContext('2d')!
    ctx.clearRect(0, 0, box.w, box.h)
    ctx.drawImage(image, box.x, box.y, box.w, box.h, 0, 0, box.w, box.h)
  }, [image, box])
  return <canvas ref={canvas} width={box.w} height={box.h} aria-hidden />
}

export default function NoiseReview(props: Props) {
  const { photo } = props
  return createPortal(
    <Review key={photo.id + ':' + photo.edit.rotation + ':' + photo.edit.mirror} {...props} />,
    document.body,
  )
}
