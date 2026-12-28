import { tr } from '../../i18n/index'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent } from 'react'
import { createPortal } from 'react-dom'
import {
  ArrowLeftRight,
  ChevronsLeftRight,
  Columns2,
  Crosshair,
  ScanFace,
  LoaderCircle,
  RefreshCcw,
  X,
} from 'lucide-react'
import { installed, models } from '../../platform/models'
import { sizeOf, type Photo } from '../../core/model'
import { sourceFor } from '../../engine/render'
import { depthFor } from '../../engine/depth/prepare'
import { matteFor } from '../../engine/masks/prepare'
import { isMatteQuality } from '../../engine/masks/cutout'
import { upscale } from '../../engine/detail'
import { applyNetwork, networkCapable } from '../../engine/develop/neural'
import { classicFor } from '../../engine/develop/reference'
import { developCpu } from '../../engine/develop/noise'
import { developDefaults } from '../../engine/develop/settings'
import { detailPixels } from '../../engine/pipeline'
import { compareLandmarks } from './landmarkCompare'
import { createSkinReview } from './skinCompare'
import { usePeek, type Peek } from './ReviewPeek'
import ReviewFaces from './ReviewFaces'
import {
  ComparisonQueue,
  comparisonBox,
  comparisonChoices,
  difference,
  frameFor,
  localFeature,
  originalSample,
  prepareInput,
  renderSample,
  replaceSide,
  skinFeature,
  trimOutput,
  viewport,
  type ComparisonFeature,
  type Annotated,
  type Display,
  type Pair,
  type Point,
  type Result,
  type Sample,
} from './compare'
import './algorithm-review.css'

type Props = {
  feature: ComparisonFeature
  photo?: Photo
  original: HTMLCanvasElement
  gpu: boolean
  onSelect: (id: string) => void
  onClose: () => void
}

const center = { x: 0.5, y: 0.5 }
const limit = (n: number) => Math.min(1, Math.max(0, n))
const duration = (n: number) =>
  n < 1 ? '<1 ms' : n < 1000 ? Math.round(n) + ' ms' : (n / 1000).toFixed(2) + ' ' + tr('秒')
const decimal = (v: number | null) => (v === null ? '—' : v > 0 && v < 0.01 ? '<0.01' : v.toFixed(2))
const views: Record<ComparisonFeature, [Display, string][]> = {
  faces: [],
  pose: [],
  repair: [],
  texture: [],
  tone: [],
  depth: [
    ['depth', '深度图'],
    ['lighting', '同灯位'],
  ],
  cutout: [
    ['dark', '深色背景'],
    ['light', '浅色背景'],
    ['mask', '蒙版'],
  ],
  noise: [],
  upscale: [],
}
const advice: Partial<Record<ComparisonFeature, string>> = {
  faces: '仅比较人脸定位。检查后排小脸和侧脸，框内的五官应与照片对齐。',
  pose: '检查肩、髋、膝是否与画面对齐。遮挡或关键点不可靠时，部分美型控件不可用。',
  repair: '祛痘和祛斑均为 75。AI 与混合开启深色痣保护，请核对痣和妆容。',
  texture: '同一张脸分别试算磨皮，强度均为 60。请检查毛孔、鼻翼和发际线。',
  tone: '取同一张脸比较两种匀肤。观察皮肤的色差、明暗过渡与细纹。',
  upscale: 'AI 超清强度统一为 60。检查睫毛、细字和发丝是否出现伪影。',
  noise: 'AI 强度 60，快速降噪按选区自动估计。检查颗粒和织物细纹。',
}
const hints: Record<Display, string> = {
  depth: '亮处近，暗处远。检查头发与背景交界处、手臂间隙。',
  lighting: '同一盏左上方自然光。查看鼻梁、脸颊及肩颈的明暗变化。',
  dark: '深色底便于发现白边和浅色残留。',
  light: '浅色底便于发现发梢缺口和暗边。',
  mask: '白色保留，黑色移除，灰色代表半透明。',
  pixels: '',
}

function comparisonSource(original: HTMLCanvasElement, feature: ComparisonFeature, focus: Point) {
  const box = comparisonBox(original, feature, focus)
  const frame = frameFor(original, feature, box)
  let input: ReturnType<typeof prepareInput> | undefined
  function read() {
    return (input ??= prepareInput(original, frame))
  }
  return { original, feature, box, frame, read }
}
// All subjects use the same private image and cached face meshes. Changing
// faces discards the two rendered results, without keeping a pair per face.
function comparisonSession(
  { original, feature, box, frame, read }: ReturnType<typeof comparisonSource>,
  gpu: boolean,
  fullSize: boolean,
  iso?: number,
  person?: number,
) {
  const cache = new Map<string, Result>()
  let skin: ReturnType<typeof createSkinReview> | undefined
  const prepare = skinFeature(feature)
    ? async (signal: AbortSignal) => {
        const { image, pixels } = read()
        skin ??= createSkinReview(image, pixels, feature, gpu, person)
        await skin.prepare(signal)
      }
    : undefined
  async function compute(id: string, signal: AbortSignal): Promise<Sample | Annotated> {
    const { image, pixels } = read()
    signal.throwIfAborted()
    if (feature === 'faces' || feature === 'pose') return compareLandmarks(image, feature, id, gpu, signal)
    if (skin) return skin.compute(id, signal)
    if (feature === 'depth' && (id === 'depth' || id === 'depth-full')) return depthFor(image, gpu, true, id)
    if (feature === 'cutout' && isMatteQuality(id)) return matteFor(image, gpu, id)
    if (feature === 'noise') {
      if (id === 'manual') {
        const settings = classicFor(original, developDefaults, iso)
        return trimOutput(gpu ? detailPixels(pixels, settings) : developCpu(pixels, settings), frame)
      }
      if (id === 'drunet' || id === 'denoise') {
        const result = await applyNetwork(
          pixels,
          60,
          signal,
          fullSize ? { full: original, rect: frame.source } : undefined,
          undefined,
          gpu,
          id,
        )
        return trimOutput(result, frame)
      }
    }
    if (feature === 'upscale' && (id === 'bicubic' || id === 'detail' || id === 'quick')) {
      const output = await upscale(image, { model: id, strength: id === 'bicubic' ? 0 : 60, signal, gpu })
      signal.throwIfAborted()
      const ctx = output.getContext('2d', { willReadFrequently: true })!
      return trimOutput(ctx.getImageData(0, 0, output.width, output.height), frame)
    }
    throw Error('未找到所选算法')
  }
  return {
    read,
    prepare,
    compute,
    cache,
    frame,
    box,
    face: () => skin?.focus(),
    subject: () => skin?.subject(),
  }
}
type Session = ReturnType<typeof comparisonSession>

function useResults(session: Session, pair: Pair, paused: boolean) {
  const [queue] = useState(() => new ComparisonQueue())
  const [state, set] = useState<{
    session: Session
    values: Map<string, Result>
    running?: string
    error?: string
  }>()
  useEffect(() => {
    if (paused) return
    const timer = window.setTimeout(() => {
      const publish = (running?: string) => set({ session, values: new Map(session.cache), running })
      try {
        session.read() // shared crop and copy, outside both timers
        void queue.run(pair, session.cache, session.compute, publish, session.prepare)
      } catch (e) {
        set({ session, values: new Map(), error: e instanceof Error ? e.message : '无法读取预览图' })
      }
    }, 110)
    return () => {
      window.clearTimeout(timer)
      queue.cancel()
    }
  }, [session, pair, queue, paused])
  return !paused && state?.session === session ? state : undefined
}

function Navigator({
  original,
  feature,
  focus,
  change,
}: Pick<Props, 'original' | 'feature'> & { focus: Point; change: (point: Point) => void }) {
  const thumb = useRef<HTMLCanvasElement>(null)
  const drag = useRef<{ id: number; dx: number; dy: number; start: Point } | null>(null)
  const [draft, draw] = useState<Point>()
  const point = draft ?? focus
  const local = localFeature(feature)
  const box = comparisonBox(original, feature, point)
  const { width: w, height: h } = original
  const fit = Math.min(222 / w, 133 / h)
  const width = Math.max(1, w * fit),
    height = Math.max(1, h * fit)
  useLayoutEffect(() => {
    const image = thumb.current!
    const ctx = image.getContext('2d')!
    ctx.clearRect(0, 0, image.width, image.height)
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(original, 0, 0, image.width, image.height)
  }, [original])
  function locate(e: PointerEvent) {
    const r = thumb.current!.getBoundingClientRect()
    return { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height }
  }
  function move(e: PointerEvent, done = false) {
    const d = drag.current
    if (!d || d.id !== e.pointerId) return
    const p = locate(e)
    const click = done && Math.hypot(p.x - d.start.x, p.y - d.start.y) < 0.01
    const next = { x: limit(p.x - (click ? 0 : d.dx)), y: limit(p.y - (click ? 0 : d.dy)) }
    if (done) {
      drag.current = null
      draw(undefined)
      change(next)
    } else draw(next)
  }
  const l = box.x / w,
    t = box.y / h,
    r = box.w / w,
    b = box.h / h
  return (
    <button
      type="button"
      className="ar-thumb"
      aria-label={tr('选择对比区域')}
      title={local ? tr('点击或拖动框选区，方向键微调') : tr('点击缩略图放大查看')}
      style={{ width, height }}
      onPointerDown={(e) => {
        if (e.button !== 0 || !e.isPrimary) return
        const p = locate(e)
        const inside = local && p.x >= l && p.x <= l + r && p.y >= t && p.y <= t + b
        drag.current = {
          id: e.pointerId,
          start: p,
          dx: inside ? p.x - l - r / 2 : 0,
          dy: inside ? p.y - t - b / 2 : 0,
        }
        e.currentTarget.setPointerCapture(e.pointerId)
        move(e)
      }}
      onPointerMove={(e) => move(e)}
      onPointerUp={(e) => move(e, true)}
      onLostPointerCapture={() => {
        drag.current = null
        draw(undefined)
      }}
      onKeyDown={(e) => {
        const step = e.shiftKey ? 64 : 12
        const dx = e.key === 'ArrowRight' ? step : e.key === 'ArrowLeft' ? -step : 0
        const dy = e.key === 'ArrowDown' ? step : e.key === 'ArrowUp' ? -step : 0
        if (!dx && !dy) return
        e.preventDefault()
        change({
          x: limit((local ? l + r / 2 : focus.x) + dx / w),
          y: limit((local ? t + b / 2 : focus.y) + dy / h),
        })
      }}
      onClick={(e) => {
        if (!e.detail) change(center)
      }}
    >
      <canvas ref={thumb} width={Math.round(2 * width)} height={Math.round(2 * height)} />
      {local ? (
        <span
          style={{ left: 100 * l + '%', top: 100 * t + '%', width: 100 * r + '%', height: 100 * b + '%' }}
        />
      ) : (
        <i style={{ left: 100 * point.x + '%', top: 100 * point.y + '%' }} />
      )}
    </button>
  )
}

function prepareView(
  session: Session,
  first: Result | undefined,
  second: Result | undefined,
  display: Display,
) {
  if (!first || !second || 'error' in first || 'error' in second) return null
  const pixels = session.read().pixels
  const a = renderSample(pixels, first.sample, display),
    b = renderSample(pixels, second.sample, display)
  const gain = display === 'depth' || display === 'lighting' ? 32 : 8
  return { a, b, source: originalSample(pixels, session.frame), gain, delta: difference(a, b, gain) }
}
type View = NonNullable<ReturnType<typeof prepareView>>
function Pixels({
  sample,
  name,
  view,
  zoom,
}: {
  sample: ImageData
  name: string
  view: ReturnType<typeof viewport>
  zoom: number
}) {
  const node = useRef<HTMLCanvasElement>(null)
  useLayoutEffect(() => {
    node.current!.getContext('2d')!.putImageData(sample, 0, 0)
  }, [sample])
  return (
    <canvas
      ref={node}
      width={sample.width}
      height={sample.height}
      aria-label={tr(name)}
      style={{
        left: -view.x,
        top: -view.y,
        width: view.w,
        height: view.h,
        imageRendering: zoom ? 'pixelated' : 'auto',
      }}
    />
  )
}

type StageProps = {
  frame: View
  peek?: Peek
  delta: boolean
  zoom: number
  focus: Point
  move: (focus: Point) => void
  labels: string[]
}
function Stage({ frame, peek, delta, zoom, focus, move, labels }: StageProps) {
  const area = useRef<HTMLDivElement>(null)
  const action = useRef<{ id: number; pan: boolean; start: Point; center: Point } | null>(null)
  const [size, measure] = useState({ width: 1, height: 1, dpr: 1 })
  const [split, slide] = useState(0.5)
  useLayoutEffect(() => {
    const node = area.current!
    const update = () =>
      measure({
        width: Math.max(1, node.clientWidth),
        height: Math.max(1, node.clientHeight),
        dpr: window.devicePixelRatio || 1,
      })
    const observer = new ResizeObserver(update)
    observer.observe(node)
    window.addEventListener('resize', update)
    update()
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', update)
    }
  }, [])
  const view = viewport(frame.a, size, size.dpr, zoom, focus)
  const canPan = view.w > view.width + 0.1 || view.h > view.height + 0.1
  const pct = 100 * split
  function track(e: PointerEvent<HTMLDivElement>) {
    const drag = action.current
    if (drag?.id !== e.pointerId) return
    if (drag.pan) {
      move({
        x: limit(drag.center.x + (drag.start.x - e.clientX) / view.w),
        y: limit(drag.center.y + (drag.start.y - e.clientY) / view.h),
      })
    } else {
      const rect = e.currentTarget.getBoundingClientRect()
      slide(limit((e.clientX - rect.left) / rect.width))
    }
  }
  return (
    <div className="ar-area" ref={area}>
      <div
        className="ar-frame"
        style={{
          width: view.width,
          height: view.height,
          cursor: canPan ? 'grab' : delta ? 'default' : 'ew-resize',
        }}
        tabIndex={canPan ? 0 : -1}
        aria-label={tr('联动查看')}
        onPointerDown={(e) => {
          if (e.button !== 0 || !e.isPrimary || ((peek || delta) && !canPan)) return
          const pan = canPan && (!!peek || !(e.target as HTMLElement).closest('[role=slider]'))
          action.current = {
            id: e.pointerId,
            pan,
            center: view.center,
            start: { x: e.clientX, y: e.clientY },
          }
          e.currentTarget.setPointerCapture(e.pointerId)
          if (!pan) track(e)
        }}
        onPointerMove={track}
        onPointerUp={(e) => {
          track(e)
          action.current = null
        }}
        onLostPointerCapture={() => {
          action.current = null
        }}
        onDoubleClick={() => {
          slide(0.5)
          move(center)
        }}
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget) return
          const delta = e.shiftKey ? 80 : 16
          const dx = e.key === 'ArrowLeft' ? -delta : e.key === 'ArrowRight' ? delta : 0
          const dy = e.key === 'ArrowUp' ? -delta : e.key === 'ArrowDown' ? delta : 0
          if (!dx && !dy) return
          e.preventDefault()
          move({ x: limit(view.center.x + dx / view.w), y: limit(view.center.y + dy / view.h) })
        }}
      >
        <div style={{ opacity: peek ? 0 : 1 }}>
          {delta ? (
            <Pixels sample={frame.delta.image} name="放大差异" view={view} zoom={zoom} />
          ) : (
            <>
              <div className="ar-half" style={{ clipPath: 'inset(0 ' + (100 - pct) + '% 0 0)' }}>
                <Pixels sample={frame.a} name="左侧结果" view={view} zoom={zoom} />
              </div>
              <div className="ar-half" style={{ clipPath: 'inset(0 0 0 ' + pct + '%)' }}>
                <Pixels sample={frame.b} name="右侧结果" view={view} zoom={zoom} />
              </div>
              <div
                className="ar-grip"
                role="slider"
                aria-label={tr('对比分割线')}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(pct)}
                tabIndex={0}
                style={{ left: pct + '%' }}
                onKeyDown={(e) => {
                  const d = e.shiftKey ? 0.1 : 0.01
                  const next = { ArrowLeft: split - d, ArrowRight: split + d, Home: 0, End: 1 }[e.key]
                  if (next !== undefined) {
                    e.preventDefault()
                    slide(limit(next))
                  }
                }}
              >
                <span>
                  <ChevronsLeftRight size={17} />
                </span>
              </div>
            </>
          )}
        </div>
        {peek && <Pixels sample={frame[peek]} name="临时查看" view={view} zoom={zoom} />}
      </div>
      {peek ? (
        <span className="ar-badge">
          {peek === 'source' ? tr('原图') : peek === 'a' ? 'A　' + tr(labels[0]) : 'B　' + tr(labels[1])}
        </span>
      ) : delta ? (
        <span className="ar-badge">{tr('绝对差 ×')} {frame.gain}</span>
      ) : (
        <>
          {split > 0.05 && <span className="ar-badge">A　{tr(labels[0])}</span>}
          {split < 0.95 && <span className="ar-badge right">B　{tr(labels[1])}</span>}
        </>
      )}
    </div>
  )
}

export default function AlgorithmReview(props: Props) {
  return <Review key={props.feature} {...props} />
}
function Review({ feature, original: preview, photo, gpu, onClose, onSelect }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const library = models()
  const {
    title,
    choices,
    pair: initial,
  } = useMemo(
    () => comparisonChoices(feature, installed, library.preferences[feature]),
    [feature, library.preferences],
  )
  const [pair, choose] = useState<Pair>(initial)
  const [display, show] = useState<Display>(views[feature][0]?.[0] ?? 'pixels')
  const [delta, inspect] = useState(false)
  const [zoom, magnify] = useState(0)
  const [focus, pan] = useState(center)
  const [selection, select] = useState(center)
  const [pass, retry] = useState(0)
  const [person, selectPerson] = useState<number>()
  const { peek, buttons, key } = usePeek()
  const local = localFeature(feature)
  const dimensions = photo && sizeOf(photo, false)
  const scaled = !!dimensions && (dimensions.width !== preview.width || dimensions.height !== preview.height)
  const allowOriginal = scaled && local && !!photo && networkCapable(photo.width, photo.height)
  const [requestFull, useFull] = useState(allowOriginal && feature === 'noise')
  const [decoded, setDecoded] = useState<HTMLCanvasElement>()
  const [readError, warn] = useState('')
  const fullSize = local && (!scaled || requestFull)
  const reading = requestFull && !decoded
  const original = requestFull && decoded ? decoded : preview
  // A late camera-info refresh updates the ISO below, without canceling
  // and starting the same full-resolution decode a second time.
  useEffect(() => {
    if (!photo || !reading) return
    let live = true
    warn('')
    sourceFor({ ...photo, edit: { ...photo.edit, develop: undefined } })
      .then((image) => {
        if (live) setDecoded(image)
      })
      .catch(() => {
        if (!live) return
        useFull(false)
        warn(tr('原片读取失败，显示工作区预览。'))
      })
    return () => {
      live = false
    }
  }, [reading, photo?.id, photo?.thumb, photo?.edit.rotation, photo?.edit.mirror])
  const source = useMemo(
    () => comparisonSource(original, feature, selection),
    [original, feature, selection, pass],
  )
  const session = useMemo(
    () => comparisonSession(source, gpu, fullSize, photo?.camera?.iso, person),
    [source, gpu, fullSize, photo?.camera?.iso, person],
  )
  const state = useResults(session, pair, reading)
  const left = state?.values.get(pair[0]),
    right = state?.values.get(pair[1])
  const { frame, renderError } = useMemo(() => {
    try {
      return { frame: prepareView(session, left, right, display) }
    } catch (e) {
      return { frame: null, renderError: e instanceof Error ? e.message : '对比预览失败' }
    }
  }, [session, left, right, display])
  const error =
    renderError ??
    state?.error ??
    (left && 'error' in left ? left.error : right && 'error' in right ? right.error : '')
  const labels = pair.map((id) => choices.find((c) => c.id === id)!.label)
  const running = choices.find((c) => c.id === state?.running)
  const { visible, size } = session.frame
  const tip = advice[feature] ?? hints[display]
  const landmarks = feature === 'faces' || feature === 'pose'
  const subject = session.subject()
  const focused = useRef<Session | null>(null)
  useLayoutEffect(() => {
    if (!frame || session === focused.current) return
    focused.current = session
    const face = session.face()
    if (face) {
      pan(face)
      magnify(2)
    }
  }, [frame, session])

  useLayoutEffect(() => {
    const node = dialog.current!
    node.showModal()
    return () => node.close()
  }, [])

  function locate(point: Point) {
    if (local) {
      const box = comparisonBox(original, feature, point)
      if (box.x !== session.box.x || box.y !== session.box.y) select(point)
      pan(center)
    } else {
      pan(point)
      if (!zoom) magnify(2)
    }
  }
  return createPortal(
    <dialog
      ref={dialog}
      className="algorithm-review"
      aria-label={tr('本图对比')}
      onCancel={(e) => {
        e.preventDefault()
        e.stopPropagation()
        onClose()
      }}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.key === 'Escape') {
          e.preventDefault()
          onClose()
        } else if (frame) key(e, true)
      }}
      onKeyUp={(e) => {
        e.stopPropagation()
        key(e, false)
      }}
    >
      <header className="ar-head">
        <Columns2 size={17} />
        <strong>{tr('本图对比')}</strong>
        <span>{tr(title)}</span>
        {allowOriginal && (
          <label className="ar-resolution">
            <input
              type="checkbox"
              aria-label={tr('原片取样')}
              checked={requestFull}
              onChange={(e) => {
                useFull(e.target.checked)
                warn('')
                pan(center)
              }}
            />
            {tr('原片取样')}
          </label>
        )}
        <small>{fullSize ? tr('原尺寸局部') : tr('未调色预览')}　{tr('·　本机计算　·　不修改照片')}</small>
        <button aria-label={tr('关闭本图对比')} onClick={onClose}>
          <X size={17} />
        </button>
      </header>
      <div className="ar-body">
        <section className="ar-main" aria-label={tr('算法效果')}>
          <div className="ar-tools">
            <div>
              <button aria-pressed={!delta} onClick={() => inspect(false)}>
                {tr('分割对比')}
              </button>
              <button aria-pressed={delta} onClick={() => inspect(true)}>
                {tr('查看差异')}
              </button>
            </div>
            {!!views[feature].length && (
              <div>
                {views[feature].map(([key, label]) => (
                  <button key={key} aria-pressed={display === key} onClick={() => show(key)}>
                    {tr(label)}
                  </button>
                ))}
              </div>
            )}
            <div>
              {[0, 1, 2, 4].map((n) => (
                <button
                  key={n}
                  aria-label={n ? n * 100 + '%' : tr('适合窗口')}
                  aria-pressed={zoom === n}
                  onClick={() => {
                    magnify(n)
                    if (!n) pan(center)
                  }}
                >
                  {n ? n * 100 + '%' : tr('适合')}
                </button>
              ))}
            </div>
          </div>
          {frame ? (
            <Stage
              frame={frame}
              peek={peek}
              delta={delta}
              zoom={zoom}
              focus={focus}
              move={pan}
              labels={labels}
            />
          ) : (
            <div className="ar-wait" role="status" aria-live="polite">
              {running || !error ? (
                <>
                  <LoaderCircle className="mc-spin" size={22} />
                  <span>
                    {reading
                      ? tr('正在读取原片…')
                      : running
                        ? tr('正在计算 {0}', tr(running.label))
                        : skinFeature(feature)
                          ? tr('正在定位同一张脸…')
                          : tr('准备同一份预览…')}
                  </span>
                </>
              ) : (
                <>
                  <span>{tr(error)}</span>
                  <button onClick={() => retry(pass + 1)}>{tr('重试')}</button>
                </>
              )}
            </div>
          )}
          <div className="ar-insight" role="status">
            {frame && buttons}
            <span>
              {peek
                ? tr('松开返回对比')
                : delta
                  ? landmarks
                    ? tr('高亮显示定位标记的差异。')
                    : tr('越亮表示差异越大。亮度不代表画质。')
                  : tr('拖动中线对比，按住 A、空格或 B 单独查看。')}
            </span>
            {frame && !landmarks && (
              <strong title={tr('未放大的 RGB 平均绝对差，0 到 255。差值不表示画质高低。')}>
                {tr('平均差')} {decimal(frame.delta.mean)}　{tr('峰值')} {frame.delta.peak}
              </strong>
            )}
          </div>
        </section>
        <aside className="ar-controls" aria-label={tr('算法选择与取样')}>
          <div className="ar-locator">
            <div className="ar-row">
              <strong>{local ? tr('选择局部') : tr('查看位置')}</strong>
              {session.face() && (
                <button
                  onClick={() => {
                    pan(session.face()!)
                    magnify(2)
                  }}
                >
                  <ScanFace size={13} />
                  {tr('人脸')}
                </button>
              )}
              <button
                aria-label={tr('居中')}
                onClick={() => {
                  locate(center)
                  if (!local) magnify(0)
                }}
              >
                <Crosshair size={13} />
                {tr('居中')}
              </button>
            </div>
            <Navigator
              original={original}
              feature={feature}
              focus={local ? selection : focus}
              change={locate}
            />
            {subject && subject.options.length > 1 && (
              <ReviewFaces
                image={original}
                options={subject.options}
                selected={subject.index}
                onSelect={(index) => {
                  if (index !== subject.index) selectPerson(index)
                  else {
                    pan(subject.face)
                    magnify(2)
                  }
                }}
              />
            )}
            <div className="ar-row ar-size">
              <span>{local ? tr('点击或拖动取样') : tr('点击缩略图放大')}</span>
              <span>
                {local ? session.box.w : size.width} × {local ? session.box.h : size.height}
                {feature === 'upscale' ? tr(' → 2 倍') : ''}
              </span>
            </div>
          </div>
          <div className="ar-row ar-options">
            <strong>{tr('对比算法')}</strong>
            <button onClick={() => choose([pair[1], pair[0]])} aria-label={tr('交换左右')}>
              <ArrowLeftRight size={13} />
              {tr('交换左右')}
            </button>
          </div>
          {([0, 1] as const).map((side) => {
            const id = pair[side]
            const choice = choices.find((c) => c.id === id)!
            const model = library.catalog.find((m) => m.id === choice.requires[0])
            const result = state?.values.get(id)
            const label = side ? '右侧' : '左侧'
            return (
              <section className="ar-card" key={side} aria-label={tr('{0}方案', tr(label))}>
                <div className="ar-row">
                  <b>{side ? 'B' : 'A'}</b>
                  <select
                    value={id}
                    aria-label={tr('{0}算法', tr(label))}
                    onChange={(e) => choose(replaceSide(pair, side, e.target.value))}
                  >
                    {choices.map((c) => (
                      <option value={c.id} key={c.id}>
                        {tr(c.label)}
                      </option>
                    ))}
                  </select>
                  {id === library.preferences[feature] && <small>{tr('当前默认')}</small>}
                </div>
                <p>
                  {(result && 'summary' in result ? tr(result.summary) : undefined) ??
                    model?.model ??
                    (id === 'manual'
                      ? tr('内置 · 自动亮度与颜色降噪')
                      : id === 'bicubic'
                        ? tr('内置 · 双三次插值')
                        : tr(choice.label))}
                </p>
                {result && 'error' in result && <p className="ar-error">{tr(result.error)}</p>}
                <div className="ar-row">
                  <span>
                    {result
                      ? 'sample' in result
                        ? tr('本次 {0}', duration(result.ms))
                        : tr('未完成')
                      : running?.id === id
                        ? tr('计算中…')
                        : tr('待计算')}
                  </span>
                  <button
                    disabled={!result || 'error' in result}
                    aria-label={tr('{0}设为默认', tr(label))}
                    onClick={() => onSelect(id)}
                  >
                    {tr('设为默认')}
                  </button>
                </div>
              </section>
            )
          })}
          {readError && <p className="ar-error">{tr(readError)}</p>}
          <p className="ar-tip">{tr(tip)}</p>
          <p className="ar-tip">{tr('设为默认只更新算法选择，已有编辑保留。')}</p>
        </aside>
      </div>
      <footer className="ar-foot">
        <span title={tr('仅测量本次算法调用的总时间，模型首次加载也会计入。')}>
          {skinFeature(feature)
            ? tr('本次耗时不含共用人脸定位、取样和显示。')
            : tr('本次耗时含模型加载，不含公共取样和显示。')}
          {frame
            ? tr('{0}对比画面 {1} × {2} px。', local ? tr('含边缘取样 {0} × {1} px · ', size.width, size.height) : '', visible.w, visible.h)
            : ''}
        </span>
        <button onClick={() => retry(pass + 1)}>
          <RefreshCcw size={13} />
          {tr('重新计算')}
        </button>
      </footer>
    </dialog>,
    document.body,
  )
}
