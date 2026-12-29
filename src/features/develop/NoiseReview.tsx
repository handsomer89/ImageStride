import { tr } from '../../i18n/index'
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
import { loadFile } from '../../platform/storage'
import { profilePixels } from '../../engine/develop/profile'
import { reviewSession } from '../../engine/precision/noiseReview'
import { measuredNoise } from '../../engine/develop/meter'
import type { NoiseMeasurement } from '../../engine/develop/meter'
import { classicFor, noiseMeasurement, hasLinearNoise } from '../../engine/develop/reference'
import { decodeVariant, developDefaults, hasNoise, type DevelopSettings } from '../../engine/develop/settings'
import { applyNetwork } from '../../engine/develop/neural'
import { detailPixels, hardwareEnabled } from '../../engine/pipeline'
import { preferredAdapter } from '../../platform/models'
import { developMargin } from '../../engine/precision/noise'
import { ReviewInference, reviewKeys, reviewCenter } from '../../engine/precision/noiseReviewCache'
import './noise-review.css'

type Props = {
  photo: Photo
  preview?: HTMLCanvasElement
  iso?: number
  settings: DevelopSettings
  controls: (noise?: NoiseMeasurement) => ReactNode
  onClose: () => void
  onApply: () => void
}
type Point = { x: number; y: number }
type Rect = Point & { w: number; h: number }
type Viewport = { width: number; height: number; dpr: number }
type Drag = Point & { id: number; map: boolean; dx: number; dy: number; start: Point }
type DevelopRegion = (values: DevelopSettings, signal: AbortSignal) => Promise<ImageData>
type Patch = { key: string; rect: Rect; box: Rect; pixels: ImageData }
type Tile = {
  right: string
  left: string
  source?: string
  baseline?: string
  classic: boolean
  comparison: ImageData
  original?: ImageData
  key: string
  area: string
  pixels: ImageData
  offset: Point
}
type ReviewImage = HTMLCanvasElement | {
  preview: HTMLCanvasElement
  width: number
  height: number
}
type Stage = 'reading' | 'queued' | 'rendering' | 'ready' | 'error'
const halo = 64
const clamp = (n: number, max: number) => Math.max(0, Math.min(max, n))

// Limit model work to a bounded, unscaled source rectangle. Rendering at a
// high-DPI 100% uses one display pixel per source pixel, 200% uses two.
export function selection(
  image: ReviewImage,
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

function withContext(image: ReviewImage, box: Rect, halo: number): Rect {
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

// sourceFor already accounts for the camera's EXIF orientation at decode.
// Undo only the user's rotation and mirror when cropping the decoded PNG.
export function decodedCrop(photo: Photo, box: Rect): Rect {
  const turn = ((photo.edit.rotation % 4) + 4) % 4
  const { width, height } = photo
  const { y, w, h } = box
  const x = photo.edit.mirror ? (turn % 2 ? height : width) - box.x - w : box.x
  if (turn === 1) return { x: y, y: height - x - w, w: h, h: w }
  if (turn === 2) return { x: width - x - w, y: height - y - h, w, h }
  if (turn === 3) return { x: width - y - h, y: x, w: h, h: w }
  return { x, y, w, h }
}

// When both FBDD and recovery are enabled, the unmodified original and
// the current decode already occupy our two full-size canvases. Only read
// the requested comparison rectangle from the recovery-only PNG.
async function recoveredCrop(photo: Photo, box: Rect, png: Promise<Blob>) {
  const { x, y, w, h } = decodedCrop(photo, box)
  const pixels = await createImageBitmap(await png, x, y, w, h)
  try {
    const canvas = document.createElement('canvas')
    canvas.width = box.w
    canvas.height = box.h
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    if (!ctx) throw Error('无法读取高光保护对照区域')
    ctx.translate(box.w / 2, box.h / 2)
    ctx.scale(photo.edit.mirror ? -1 : 1, 1)
    ctx.rotate((photo.edit.rotation * Math.PI) / 2)
    ctx.drawImage(pixels, -w / 2, -h / 2, w, h)
    return ctx.getImageData(0, 0, box.w, box.h)
  } finally {
    pixels.close()
  }
}

// A display-only diagnostic. Neither output pixels nor raw files are touched.
export function residual(box: Rect, tile: Omit<Tile, 'left' | 'right'>) {
  const diff = new ImageData(box.w, box.h)
  const src = tile.pixels
  const line = src.width
  for (let y = 0, j = 0; y < box.h; y++) {
    for (let x = 0, i = 4 * ((y + tile.offset.y) * line + tile.offset.x); x < box.w; x++, j += 4, i += 4) {
      for (let c = 0; c < 3; c++)
        diff.data[j + c] = 4 * Math.abs(tile.comparison.data[i + c] - src.data[i + c])
      diff.data[j + 3] = tile.comparison.data[i + 3]
    }
  }
  return diff
}

function Review({ photo, preview, iso, settings: values, onApply, onClose, controls }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const area = useRef<HTMLDivElement>(null)
  const thumb = useRef<HTMLCanvasElement>(null)
  const before = useRef<HTMLCanvasElement>(null)
  const after = useRef<HTMLCanvasElement>(null)
  const drag = useRef<Drag | null>(null)
  const job = useRef<AbortController | null>(null)
  const original = useRef<Promise<HTMLCanvasElement> | null>(null)
  const variant = useRef<{ level: number; promise: Promise<HTMLCanvasElement> } | null>(null)
  const recoveryFile = useRef<Promise<Blob> | null>(null)
  const recovered = useRef<{ area: string; pixels: Promise<ImageData> } | null>(null)
  const source = useRef(photo)
  const linear = useRef<ReturnType<typeof reviewSession> | null>(null)
  const inference = useMemo(() => new ReviewInference<DevelopRegion>(), [])
  const [patch, setPatch] = useState<Patch>()
  const [image, setImage] = useState<ReviewImage | undefined>(() => {
    if (!preview || !hasLinearNoise(preview)) return
    const turn = photo.edit.rotation % 2
    return { preview, width: turn ? photo.height : photo.width, height: turn ? photo.width : photo.height }
  })
  const [levels, setLevels] = useState<Partial<Record<number, NoiseMeasurement>>>({})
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
  const useClassic = againstClassic && !!values.neural
  const box = useMemo(
    () =>
      image && viewport.width && viewport.height ? selection(image, viewport, zoom, side, focus) : undefined,
    [image, viewport, zoom, side, focus],
  )
  const region = box ? [box.x, box.y, box.w, box.h].join(',') : ''
  const margin = image && 'preview' in image && !values.neural ? developMargin(values) : halo
  const { inference: modelKey, right, left, original: sourceKey, baseline: baselineKey } = reviewKeys(
    region, values, useClassic, iso, hardwareEnabled(), values.neural ? preferredAdapter() : 'auto', margin,
  )
  const key = right + ';' + left
  // Recovery changes the RAW decode itself. Read a neutral decode only
  // when the user asks to see it, and never label a protected proxy as it.
  const wantOriginal = held && !!values.recover && !!image && 'preview' in image
  const readingOriginal = wantOriginal && !(tile?.source === sourceKey && tile.original)
  const centerPatch = patch?.key === key && !difference && !moving && stage === 'rendering' ? patch : undefined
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
    inference.keep()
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
      inference.keep()
      linear.current?.close()
      linear.current = null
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
    ctx.drawImage('preview' in image ? image.preview : image, 0, 0, target.width, target.height)
  }, [image, !!box])

  useLayoutEffect(() => {
    if (!image || !box || !before.current) return
    const left = before.current.getContext('2d')!
    left.clearRect(0, 0, box.w, box.h)
    if (!held && show && tile) left.putImageData(tile.comparison, -tile.offset.x, -tile.offset.y)
    else if (!readingOriginal) drawSource(left, image, box, show ? tile : undefined)
  }, [image, region, tile, show, held, readingOriginal])

  useLayoutEffect(() => {
    if (!image || !box || !show || !tile || !after.current) return
    const right = after.current.getContext('2d')!
    if (difference) right.putImageData(residual(box, tile), 0, 0)
    else right.putImageData(tile.pixels, -tile.offset.x, -tile.offset.y)
    if (centerPatch) {
      const { rect, box: center, pixels } = centerPatch
      right.putImageData(pixels, rect.x - box.x, rect.y - box.y,
        center.x - rect.x, center.y - rect.y, center.w, center.h)
    }
  }, [image, region, tile, difference, show, centerPatch])

  useLayoutEffect(() => {
    inference.keep(modelKey)
  }, [inference, modelKey])

  useLayoutEffect(() => {
    if (!image || !box) return
    setPatch(undefined)
    setError('')
    if (tile?.key === key && !readingOriginal) {
      linear.current?.settled(values)
      setStage('ready')
      return
    }
    setStage(readingOriginal ? 'reading' : 'queued')
    if (moving) return
    const controller = new AbortController()
    const { signal } = controller
    job.current = controller
    const timer = window.setTimeout(
      async () => {
        try {
          setStage(readingOriginal ? 'reading' : 'rendering')
          const p = source.current
          const level = decodeVariant(values)
          const rect = withContext(image, box, margin)
          const offset = { x: box.x - rect.x, y: box.y - rect.y }
          let pixels = tile?.right === right ? tile.pixels : undefined
          let comparison = tile?.left === left ? tile.comparison : undefined
          if ('preview' in image) {
            const session = linear.current ??= reviewSession(p)
            const crop = decodedCrop(p, rect)
            const full = await session.get(values, signal)
            signal.throwIfAborted()
            const noise = full.measurement
            setLevels(previous => previous[level] === noise ? previous : { ...previous, [level]: noise })
            // A previous edit may still be awaiting this model on the same
            // single-request worker, even after undoing a downstream slider.
            if (values.neural && (!pixels || inference.has(modelKey))) {
              const develop = await inference.run(modelKey, s => full.prepare(crop, values, s))
              signal.throwIfAborted()
              pixels ??= await develop(values, signal)
            }
            if (!pixels) {
              // Only overlay a patch on a matching baseline. Never use it for
              // a difference, a held original, or to enable Apply.
              const center = tile?.baseline === baselineKey && margin && !difference ? reviewCenter(box) : undefined
              if (center) {
                const part = withContext(image, center, margin)
                const sample = await full.render(decodedCrop(p, part), values, signal)
                signal.throwIfAborted()
                setPatch({ key, rect: part, box: center, pixels: sample })
              }
              pixels = await full.render(crop, values, signal)
            }
            signal.throwIfAborted()
            const before = { ...developDefaults, profile: values.profile, recover: values.recover }
            const classic = { ...values, neural: 0 }
            const baseline = async (settings: DevelopSettings) => {
              const frame = await session.get(settings, signal, values)
              return frame.render(crop, settings, signal)
            }
            comparison ??= useClassic
              ? await full.render(crop, hasNoise(values) || values.blotches ? classic : measuredNoise(noise, classic, iso), signal)
              : await baseline(before)
            signal.throwIfAborted()
            const previous = tile?.source === sourceKey ? tile.original : undefined
            const original = !useClassic && !values.profile?.amount && !values.recover ? comparison
              : previous ?? (values.recover && !held ? undefined : await baseline(developDefaults))
            signal.throwIfAborted()
            session.settled(values)
            setPatch(undefined)
            setTile({ area: region, key, right, left, source: sourceKey, baseline: baselineKey,
              pixels, comparison, original, classic: useClassic, offset })
            setStage('ready')
            return
          }
          let full = image
          if (level && p.raw) {
            // Keep exactly the unprocessed decode and one alternate FBDD
            // level. Finish the previous decode before starting another.
            if (variant.current && variant.current.level !== level) {
              await variant.current.promise.catch(() => undefined)
              signal.throwIfAborted()
              variant.current = null
            }
            const entry = (variant.current ??= {
              level,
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
          // Measure the actual decode being reviewed, even when its FBDD
          // setting differs from the main panel's still-uncommitted frame.
          const noise = noiseMeasurement(full)
          setLevels((previous) => (previous[level] === noise ? previous : { ...previous, [level]: noise }))
          let raw: ImageData | undefined
          const input = () => raw ??= read(full, rect)
          if (!pixels && values.neural) {
            const develop = await inference.run(modelKey, async s => {
              const cleaned = await applyNetwork(input(), values.neural, s, { full, rect }, undefined, undefined, values.model)
              return async v => detailPixels(cleaned, v)
            })
            signal.throwIfAborted()
            pixels = await develop(values, signal)
          }
          pixels ??= detailPixels(input(), values)
          signal.throwIfAborted()
          if (pixels.width !== rect.w || pixels.height !== rect.h) throw Error('返回的降噪区域尺寸错误。')
          if (!comparison && useClassic) {
            comparison = detailPixels(input(), classicFor(full, values, iso))
          }
          if (!comparison) {
            let baseline = input()
            if (p.raw && values.recover) {
              if (!values.fbdd) {
                recovered.current = { area: region, pixels: Promise.resolve(baseline) }
              } else {
                if (recovered.current?.area !== region) {
                  // Rapid pans replace the visible rectangle. Do not let
                  // several PNG decoders hold temporary buffers at once.
                  await recovered.current?.pixels.catch(() => undefined)
                  signal.throwIfAborted()
                  const png = (recoveryFile.current ??= loadFile(p.id, 0, true))
                  recovered.current = { area: region, pixels: recoveredCrop(p, rect, png) }
                }
                const entry = recovered.current
                try {
                  baseline = await entry.pixels
                } catch {
                  if (recovered.current === entry) {
                    recovered.current = null
                    recoveryFile.current = null
                  }
                  throw Error('高光保护对照读取失败，请重试。')
                }
                signal.throwIfAborted()
              }
            } else if (values.fbdd) baseline = read(image, rect)
            comparison = profilePixels(baseline, values.profile)
          }
          setTile({
            area: region,
            key, right, left,
            pixels,
            comparison,
            classic: useClassic,
            offset,
          })
          setStage('ready')
        } catch (error) {
          if (signal.aborted) return
          setStage('error')
          setError(error instanceof Error ? error.message : '处理失败，请重试。')
        } finally {
          if (job.current === controller) job.current = null
        }
      },
      tile?.right === right ? 0 : values.neural && !inference.has(modelKey) ? 280 : 60,
    )
    return () => {
      window.clearTimeout(timer)
      if (job.current === controller) {
        controller.abort()
        job.current = null
      }
    }
  }, [image, key, moving, retry, wantOriginal])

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
                : '显示降噪前后的像素差异 ×4，仅供检查。'
              : '拖动查看其他区域，按住空格查看原片。仅应用本次细节参数。')
  return (
    <dialog
      ref={dialog}
      className="noise-review"
      aria-label={tr('降噪细节对比')}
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
        <strong>{tr('降噪细节对比')}</strong>
        <span title={photo.name}>{photo.name}</span>
        {image && (
          <small>
            {image.width} × {image.height} px
          </small>
        )}
        <button type="button" aria-label={tr('关闭降噪对比')} onClick={() => leave()}>
          <X size={17} />
        </button>
      </header>
      <div className="nr-body">
        <section className="nr-main">
          <div className="nr-toolbar">
            <div className="nr-segment" role="group" aria-label={tr('预览倍率')}>
              {[1, 2].map((n) => (
                <button type="button" key={n} aria-pressed={n === zoom} onClick={() => magnify(n)}>
                  {n * 100}%
                </button>
              ))}
            </div>
            <button type="button" onClick={recenter}>
              <Crosshair size={14} />
              {tr('居中')}
            </button>
            <div className="nr-segment" role="group" aria-label={tr('比较方式')}>
              <button type="button" aria-pressed={!side} onClick={() => sideBySide(false)}>
                <SquareSplitHorizontal size={14} />
                {tr('滑动对比')}
              </button>
              <button type="button" aria-pressed={side} onClick={() => sideBySide(true)}>
                <Columns2 size={14} />
                {tr('并排对比')}
              </button>
            </div>
            <button
              type="button"
              aria-pressed={difference}
              title={tr('查看四倍像素差异，不改变输出')}
              onClick={() => setDifference((v) => !v)}
            >
              {tr('差异 ×4')}
            </button>
          </div>
          <div ref={area} className="nr-view" aria-busy={busy}>
            {image && box && (
              <div
                className={'nr-pair' + (side ? ' nr-side' : '')}
                role="group"
                aria-label={tr('拖动查看原图局部')}
                tabIndex={0}
                onPointerDown={(e) => pan(e, false)}
                {...gesture}
              >
                <div className="nr-picture" style={display}>
                  <canvas
                    ref={before}
                    width={box.w}
                    height={box.h}
                    aria-label={tr('降噪前')}
                    style={{
                      clipPath: side || held || !show ? undefined : 'inset(0 ' + (100 - split) + '% 0 0)',
                    }}
                  />
                  {(!show || side || held || split > 16) && (
                    <span>{held || !show ? tr('原片') : tile?.classic ? tr('经典降噪') : tr('降噪前')}</span>
                  )}
                </div>
                <div className="nr-picture nr-result" style={display}>
                  <canvas
                    ref={after}
                    width={box.w}
                    height={box.h}
                    aria-label={tr('降噪后')}
                    hidden={!show || held}
                    style={{ clipPath: side ? undefined : 'inset(0 0 0 ' + split + '%)' }}
                  />
                  {side && held && !readingOriginal && <Original image={image} box={box} tile={show ? tile : undefined} />}
                  {((side && held) || (show && (side || (!held && split < 84)))) && (
                    <span>
                      {held
                        ? tr('原片')
                        : !fresh
                          ? tr(centerPatch ? '局部处理中' : '上次结果')
                          : difference
                            ? tr('差异 ×4')
                            : tile?.classic
                              ? values.luminance || values.colorNoise || values.blotches
                                ? tr('混合降噪')
                                : tr('AI 降噪')
                              : tr('降噪后')}
                    </span>
                  )}
                </div>
                {!side && show && !held && (
                  <div
                    className="nr-divider"
                    role="slider"
                    tabIndex={0}
                    aria-label={tr('降噪对比位置')}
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
                {stage === 'reading' ? tr('读取原片') : tr('局部处理中')}
              </span>
            )}
          </div>
          <div className="nr-nav">
            <button
              type="button"
              className="nr-map"
              aria-label={tr('选择降噪预览区域')}
              disabled={!image}
              title={tr('点击重定位，拖动选框或用方向键平移')}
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
              <b>{tr('选取局部')}</b>
              {box && (
                <span>
                  {box.w} × {box.h} px
                </span>
              )}
              <p>
                {tr('点击缩略图或拖动选框查看噪点、细纹与边缘。')}
                <br />
                {photo.raw
                  ? tr('两侧保留相同的 RAW 影调和高光设置，按住原图查看未处理版本。')
                  : tr('按原片分辨率检查，不叠加调色、人像或裁剪。')}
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
              {tr('按住原图')}
            </button>
          </div>
        </section>
        <aside className="nr-controls" aria-label={tr('降噪预览参数')}>
          {values.neural > 0 && (
            <label className="nr-classic">
              <input
                type="checkbox"
                checked={useClassic}
                onChange={(e) => compareClassic(e.target.checked)}
              />
              {tr('与经典对比')}
            </label>
          )}
          {controls(levels[decodeVariant(values)])}
        </aside>
      </div>
      <footer className="nr-foot">
        <span role={error ? 'alert' : 'status'} title={tr(note)}>
          {tr(note)}
        </span>
        {error && (
          <button type="button" onClick={() => attempt((n) => n + 1)}>
            {tr('重试')}
          </button>
        )}
        <button type="button" onClick={() => leave()}>
          {tr('取消')}
        </button>
        <button type="button" className="primary" disabled={!fresh} onClick={() => leave(true)}>
          {tr('应用')}
        </button>
      </footer>
    </dialog>
  )
}

// Use the proxy for navigation while the exact, native-pixel proof loads.
function drawSource(ctx: CanvasRenderingContext2D, image: ReviewImage, box: Rect, tile?: Tile) {
  if (tile?.original) {
    ctx.putImageData(tile.original, -tile.offset.x, -tile.offset.y)
    return
  }
  const src = 'preview' in image ? image.preview : image
  const sx = src.width / image.width, sy = src.height / image.height
  ctx.drawImage(src, box.x * sx, box.y * sy, box.w * sx, box.h * sy, 0, 0, box.w, box.h)
}

function Original({ image, box, tile }: { image: ReviewImage; box: Rect; tile?: Tile }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  useLayoutEffect(() => {
    const ctx = canvas.current!.getContext('2d')!
    ctx.clearRect(0, 0, box.w, box.h)
    drawSource(ctx, image, box, tile)
  }, [image, box, tile])
  return <canvas ref={canvas} width={box.w} height={box.h} aria-hidden />
}

export default function NoiseReview(props: Props) {
  const { photo } = props
  return createPortal(
    <Review key={photo.id + ':' + photo.edit.rotation + ':' + photo.edit.mirror} {...props} />,
    document.body,
  )
}
