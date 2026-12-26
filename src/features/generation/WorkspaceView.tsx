import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent,
  type KeyboardEvent,
  type CSSProperties,
} from 'react'
import {
  Columns2,
  Eye,
  Image as ImageIcon,
  Minus,
  Plus,
  SquareDashed,
  ChevronsLeftRight,
  Scan,
} from 'lucide-react'
import { limit, type Box } from '../../engine/generation/geometry'
import type { Placement } from '../../engine/generation/workflow'
import type { MaskPoint } from '../../engine/masks/brush'
import type { SelectionTool, ToolStroke } from '../../engine/generation/marks'
import { isPointTool } from '../../engine/generation/object'
import type { ObjectPoint } from '../../engine/masks/objectSelection'
import './placement.css'

type PlacementControl = Placement & { aspect: number; change: (patch: Partial<Placement>) => void }
type Props = {
  splitByDefault: boolean
  before?: HTMLCanvasElement
  emptyPhoto?: string
  after?: HTMLCanvasElement
  overlay?: HTMLCanvasElement
  brush: SelectionTool | null
  focusBox?: Box
  diameter: number
  peek: boolean
  onPeek: (p: boolean) => void
  onStroke: (s: ToolStroke) => void
  object?: { points: readonly ObjectPoint[]; completed: number; add: (point: ObjectPoint) => void }
  title: string
  placement?: PlacementControl
}
type Cursor = { x: number; y: number }
type Drag = {
  id: number
  kind: 'split' | 'pan' | 'brush' | 'point'
  origin: Cursor
  from: Cursor
  points: MaskPoint[]
  tool: ToolStroke['mode'] | null
  point?: ObjectPoint
}
const zero = { x: 0, y: 0 }
function ViewPixels({ source, style }: { source: HTMLCanvasElement; style?: CSSProperties }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useLayoutEffect(() => {
    const c = ref.current!
    c.width = source.width
    c.height = source.height
    c.getContext('2d', { willReadFrequently: true })!.drawImage(source, 0, 0)
  }, [source])
  return <canvas ref={ref} style={style} />
}
export default function WorkspaceView({
  splitByDefault,
  before,
  emptyPhoto,
  after,
  overlay,
  brush,
  diameter,
  peek,
  onPeek,
  onStroke,
  object,
  title,
  placement,
  focusBox,
}: Props) {
  const [split, toggle] = useState(splitByDefault)
  const [divider, divide] = useState(0.5)
  const [zoom, scale] = useState(1)
  const [offset, pan] = useState(zero)
  const [size, measure] = useState({ width: 1, height: 1 })
  const surface = useRef<HTMLDivElement>(null),
    frame = useRef<HTMLDivElement>(null)
  const cursor = useRef<HTMLSpanElement>(null)
  const pointer = useRef<Cursor | undefined>(undefined)
  const draft = useRef<HTMLCanvasElement>(null)
  const drag = useRef<Drag | undefined>(undefined)
  const base = after ?? before
  const w = base?.width || 1,
    h = base?.height || 1
  useLayoutEffect(() => {
    const el = surface.current!
    const obs = new ResizeObserver(() => measure({ width: el.clientWidth, height: el.clientHeight }))
    obs.observe(el)
    return () => obs.disconnect()
  }, [])
  function fit() {
    scale(1)
    pan(zero)
  }
  useLayoutEffect(() => {
    fit()
    divide(0.5)
  }, [w, h])
  const fitScale = Math.max(0.001, Math.min((size.width - 32) / w, (size.height - 32) / h))
  const factor = fitScale * zoom
  const width = Math.max(1, w * factor),
    height = Math.max(1, h * factor)
  const mx = Math.max(0, (width - size.width) / 2 + 12),
    my = Math.max(0, (height - size.height) / 2 + 12)
  const dx = limit(offset.x, -mx, mx),
    dy = limit(offset.y, -my, my)
  const showSplit = !!before && !!after && !peek && split && !brush
  const showBefore = !!before && (peek || !after || !!brush)
  const placing = placement && !brush && !showSplit
  const pointing = isPointTool(brush) && !!object
  function positionCursor() {
    const point = pointer.current,
      circle = cursor.current
    if (!circle || !frame.current || !point) return
    const rect = frame.current.getBoundingClientRect()
    const x = point.x - rect.left,
      y = point.y - rect.top
    circle.style.transform = 'translate(' + x + 'px,' + y + 'px) translate(-50%,-50%)'
    circle.style.visibility =
      !peek && x >= 0 && y >= 0 && x <= rect.width && y <= rect.height ? 'visible' : 'hidden'
  }
  useLayoutEffect(positionCursor, [zoom, dx, dy, brush, peek, width, height])
  function focusOn(box: Box) {
    const next = limit(
      Math.min((size.width - 42) / (w * box.w), (size.height - 42) / (h * box.h)) / fitScale,
      1,
      18,
    )
    scale(next)
    pan({
      x: (0.5 - box.x - box.w / 2) * w * fitScale * next,
      y: (0.5 - box.y - box.h / 2) * h * fitScale * next,
    })
    if (showSplit) divide(limit(box.x + box.w / 2, 0.01, 0.99))
  }
  function stroke(event: PointerEvent, d: Drag) {
    const el = frame.current!,
      rect = el.getBoundingClientRect()
    const x = limit((event.clientX - rect.left) / rect.width, 0, 1),
      y = limit((event.clientY - rect.top) / rect.height, 0, 1)
    if (d.kind === 'split') {
      divide(limit(x, 0.01, 0.99))
      return
    }
    if (d.kind === 'point') {
      if (Math.hypot(event.clientX - d.origin.x, event.clientY - d.origin.y) <= 5) return
      d.kind = 'pan'
    }
    if (d.kind === 'pan') {
      pan({
        x: limit(d.from.x + event.clientX - d.origin.x, -mx, mx),
        y: limit(d.from.y + event.clientY - d.origin.y, -my, my),
      })
      return
    }
    // Pointer capture sends moves from outside the photograph as well. Stop
    // at the boundary so dragging around the canvas cannot paint an edge.
    if (
      event.clientX < rect.left ||
      event.clientX > rect.right ||
      event.clientY < rect.top ||
      event.clientY > rect.bottom
    ) {
      end(event)
      if (el.hasPointerCapture(event.pointerId)) el.releasePointerCapture(event.pointerId)
      if (cursor.current) cursor.current.style.visibility = 'hidden'
      return
    }
    const last = d.points.at(-1)
    // The mask interpolator fills the segment. Cap the oversampling of a
    // large, zoomed brush without decimating the vertices of the lasso.
    const spacing = d.tool === 'lasso' ? 0.75 : Math.max(0.75, diameter * factor * 0.045)
    if (
      !d.tool ||
      !draft.current ||
      d.points.length >= 8192 ||
      (last && Math.hypot((last.x - x) * width, (last.y - y) * height) < spacing)
    )
      return
    const r = diameter / (2 * w)
    d.points.push({ x, y, r })
    const c = draft.current
    const ctx = c.getContext('2d')!
    if (d.tool === 'lasso') {
      ctx.clearRect(0, 0, c.width, c.height)
      ctx.strokeStyle = '#fff'
      ctx.lineWidth = Math.max(1, 1.5 / factor)
      ctx.fillStyle = '#ff594f'
      ctx.beginPath()
      ctx.moveTo(d.points[0].x * c.width, d.points[0].y * c.height)
      for (let i = 1; i < d.points.length; i++) ctx.lineTo(d.points[i].x * c.width, d.points[i].y * c.height)
      ctx.closePath()
      ctx.fill('evenodd')
      ctx.stroke()
      return
    }
    ctx.strokeStyle = d.tool === 'add' ? '#ff594f' : '#65d8ff'
    ctx.lineWidth = 2 * r * c.width
    ctx.lineCap = 'round'
    ctx.beginPath()
    ctx.moveTo((last?.x ?? x) * c.width, (last?.y ?? y) * c.height)
    ctx.lineTo(x * c.width + 0.01, y * c.height)
    ctx.stroke()
  }
  function end(e: PointerEvent, cancel = false) {
    const d = drag.current
    if (d?.id !== e.pointerId) return
    drag.current = undefined
    const c = draft.current
    if (c) c.getContext('2d')!.clearRect(0, 0, c.width, c.height)
    if (
      !cancel &&
      !peek &&
      pointing &&
      d.kind === 'point' &&
      d.point &&
      e.type === 'pointerup' &&
      Math.hypot(e.clientX - d.origin.x, e.clientY - d.origin.y) <= 5
    )
      object.add(d.point)
    if (!cancel && d.kind === 'brush' && d.tool && d.points.length >= (d.tool === 'lasso' ? 3 : 1))
      onStroke({ points: d.points, mode: d.tool })
  }
  return (
    <section className="gw-stage" aria-label="生成预览">
      <div className="gw-preview-tools">
        <button
          aria-label="单图预览"
          aria-pressed={!split}
          disabled={!after || !before || !!brush}
          onClick={() => toggle(false)}
        >
          <ImageIcon size={14} />
          单图
        </button>
        <button
          aria-label="分割对比"
          aria-pressed={split && !!after && !!before}
          disabled={!after || !before || !!brush}
          onClick={() => toggle(true)}
        >
          <Columns2 size={14} />
          对比
        </button>
        <button
          aria-label="按住看原片"
          disabled={(!after && !overlay) || !before}
          onPointerDown={(e) => {
            e.currentTarget.setPointerCapture(e.pointerId)
            onPeek(true)
          }}
          onLostPointerCapture={() => onPeek(false)}
          onPointerUp={() => onPeek(false)}
        >
          <Eye size={14} />
          原图
        </button>
        <span />
        {focusBox && (
          <button title="放大并居中当前选区，点击缩放百分比恢复全图" onClick={() => focusOn(focusBox)}>
            <Scan size={14} />
            定位选区
          </button>
        )}
        <button aria-label="缩小预览" disabled={!base} onClick={() => scale(limit(zoom / 1.4, 1, 18))}>
          <Minus size={14} />
        </button>
        <button disabled={!base} onClick={fit} title="适应窗口">
          <SquareDashed size={13} />
          {base ? Math.round(factor * 100 * (window.devicePixelRatio || 1)) + '%' : '适应'}
        </button>
        <button aria-label="放大预览" disabled={!base} onClick={() => scale(limit(zoom * 1.4, 1, 18))}>
          <Plus size={14} />
        </button>
      </div>
      <div
        className="gw-surface"
        ref={surface}
        onWheel={(e) => {
          if (!base || drag.current || !e.deltaY) return
          const next = limit(zoom * (e.deltaY > 0 ? 1 / 1.16 : 1.16), 1, 18)
          if (next === 1) return fit()
          const box = e.currentTarget.getBoundingClientRect()
          const x = e.clientX - box.left - box.width / 2,
            y = e.clientY - box.top - box.height / 2
          pan({ x: x + ((dx - x) * next) / zoom, y: y + ((dy - y) * next) / zoom })
          scale(next)
          pointer.current = { x: e.clientX, y: e.clientY }
        }}
      >
        {base ? (
          <div
            className="gw-frame"
            ref={frame}
            style={{
              width,
              height,
              transform: 'translate(' + dx + 'px,' + dy + 'px)',
              cursor: peek
                ? 'grab'
                : brush === 'lasso' || pointing
                  ? 'crosshair'
                  : brush
                    ? 'none'
                    : zoom > 1
                      ? 'grab'
                      : showSplit
                        ? 'ew-resize'
                        : 'default',
            }}
            onContextMenu={(e) => e.preventDefault()}
            onDoubleClick={() => {
              if (!brush) fit()
            }}
            onPointerDown={(e) => {
              if (drag.current || !e.isPrimary) return
              e.preventDefault()
              const slide = showSplit && (!!(e.target as HTMLElement).closest('.gw-divider') || zoom === 1)
              const select = pointing && e.button === 0 && !peek
              const rect = e.currentTarget.getBoundingClientRect()
              const d: Drag = {
                id: e.pointerId,
                kind: select
                  ? 'point'
                  : e.button === 0 && brush && !peek
                    ? 'brush'
                    : slide && e.button === 0
                      ? 'split'
                      : 'pan',
                from: { x: dx, y: dy },
                origin: { x: e.clientX, y: e.clientY },
                points: [],
                tool: isPointTool(brush) ? null : brush,
                point: select
                  ? {
                      x: limit((e.clientX - rect.left) / rect.width, 0, 1),
                      y: limit((e.clientY - rect.top) / rect.height, 0, 1),
                      positive: brush === 'point-add' && !e.altKey,
                    }
                  : undefined,
              }
              drag.current = d
              e.currentTarget.setPointerCapture(e.pointerId)
              stroke(e, d)
            }}
            onPointerMove={(e) => {
              pointer.current = { x: e.clientX, y: e.clientY }
              if (brush) positionCursor()
              if (drag.current?.id === e.pointerId) stroke(e, drag.current)
            }}
            onPointerLeave={() => {
              pointer.current = undefined
              if (cursor.current) cursor.current.style.visibility = 'hidden'
            }}
            onPointerUp={end}
            onPointerCancel={(e) => end(e, true)}
            onLostPointerCapture={end}
          >
            {before && (
              <ViewPixels
                source={before}
                style={{ visibility: showBefore || showSplit ? 'visible' : 'hidden' }}
              />
            )}
            {after && !showBefore && (
              <ViewPixels
                source={after}
                style={showSplit ? { clipPath: 'inset(0 0 0 ' + divider * 100 + '%)' } : undefined}
              />
            )}
            {showSplit && (
              <div
                className="gw-divider"
                style={{ left: divider * 100 + '%' }}
                tabIndex={0}
                role="slider"
                aria-label="原图和生成结果分隔线"
                aria-valuenow={Math.round(divider * 100)}
                aria-valuemin={1}
                aria-valuemax={99}
                onKeyDown={(e) => {
                  if (e.key === 'ArrowLeft' || e.key === 'ArrowRight')
                    divide(limit(divider + (e.key === 'ArrowLeft' ? -0.03 : 0.03), 0.01, 0.99))
                }}
              >
                <ChevronsLeftRight size={17} />
              </div>
            )}
            {overlay && !peek && <ViewPixels source={overlay} />}
            {pointing &&
              !peek &&
              object.points.map((point, i) => (
                <span
                  key={i}
                  aria-hidden="true"
                  className="gw-object-pin"
                  data-positive={point.positive}
                  data-pending={i >= object.completed}
                  style={{ left: point.x * 100 + '%', top: point.y * 100 + '%' }}
                >
                  {point.positive ? '+' : '−'}
                </span>
              ))}
            {placing && (
              <PlacementLayer
                value={placement}
                generated={!!after}
                peek={peek}
                width={w}
                height={h}
                factor={factor}
              />
            )}
            {brush && !pointing && (
              <>
                <canvas className="gw-draft" ref={draft} width={w} height={h} />
                {brush !== 'lasso' && (
                  <span
                    ref={cursor}
                    className="gw-cursor"
                    style={{ width: diameter * factor, height: diameter * factor }}
                  />
                )}
              </>
            )}
          </div>
        ) : (
          <div className="gw-empty-art">
            <ImageIcon size={54} strokeWidth={1.1} />
            <b>{emptyPhoto ?? '文字生成图片'}</b>
            {!emptyPhoto && <span>填写场景、光线和构图，选择画幅后开始生成</span>}
          </div>
        )}
        {base && (
          <div className="gw-tags">
            <span>{showSplit || peek ? '原图' : title}</span>
            {showSplit && <span>生成结果</span>}
          </div>
        )}
      </div>
      <div className="gw-view-help">
        <span>
          {pointing
            ? '点击选物 · Alt+单击减选 · 拖动平移'
            : brush
              ? brush === 'lasso'
                ? '圈选后松开 · E 擦除 · 右键平移'
                : 'B 涂抹 · E 擦除 · [ ] 笔径 · 右键平移'
              : placing
                ? '点击定位 · 拖角缩放 · 方向键微调 · 右键平移'
                : after && before
                  ? '按住空格看原图 · 拖动分隔线对比'
                  : '滚轮缩放 · 放大后拖动平移'}
        </span>
        <span>{base ? w + ' × ' + h + ' 预览' : ''}</span>
      </div>
    </section>
  )
}

const corners = { nw: '左上', ne: '右上', sw: '左下', se: '右下' }
type Corner = keyof typeof corners
type PlacementDrag = Placement & { id: number; start: Cursor; corner?: Corner; click: boolean }

// Project pointer travel onto the chosen corner's diagonal. The object stays
// centred and proportional even if the pointer strays off that diagonal.
function scaledWidth(start: number, corner: Corner, dx: number, dy: number, aspect: number) {
  const x = corner.endsWith('e') ? dx : -dx
  const y = corner.startsWith('s') ? dy : -dy
  const k = 1 / aspect
  return limit(start + (2 * (x + k * y)) / (1 + k * k), 0.04, 1)
}

// Leave a usable handle on the image if the layer extends past its edge.
// For tiny objects, keep the corners clear of the move control in the middle.
function handlePosition(end: boolean, center: number, span: number, frame: number) {
  const reach = (end ? 1 : -1) * Math.max(16, span / 2)
  return span / 2 + limit(reach, 8 - center * frame, (1 - center) * frame - 8)
}

function PlacementLayer({
  value,
  generated,
  peek,
  width,
  height,
  factor,
}: {
  value: PlacementControl
  generated: boolean
  peek: boolean
  width: number
  height: number
  factor: number
}) {
  const { x, y, size, aspect, change } = value
  const boxWidth = width * factor * size
  const boxHeight = boxWidth / aspect
  const center = useRef<HTMLDivElement>(null)
  const drag = useRef<PlacementDrag | null>(null)
  const [active, mark] = useState<Corner | 'move' | null>(null)
  const hint = useId()
  const move = (x: number, y: number) => change({ x: limit(x, 0, 1), y: limit(y, 0, 1) })
  function start(e: PointerEvent<HTMLDivElement>) {
    // Leave the right button to the frame's existing pan handler.
    if (peek || e.button !== 0 || !e.isPrimary || drag.current) return
    e.preventDefault()
    e.stopPropagation()
    const target = e.target as HTMLElement
    const handle = target.closest<HTMLElement>('[data-corner]')
    const corner = handle?.dataset.corner as Corner | undefined
    const rect = e.currentTarget.getBoundingClientRect()
    const locate = !target.closest('.gw-placement')
    const origin = locate
      ? { x: (e.clientX - rect.left) / rect.width, y: (e.clientY - rect.top) / rect.height }
      : { x, y }
    const click = !locate && !corner && !target.closest('.gw-placement-center')
    drag.current = { ...origin, size, id: e.pointerId, start: { x: e.clientX, y: e.clientY }, corner, click }
    e.currentTarget.setPointerCapture(e.pointerId)
    const focus = handle ?? center.current
    focus?.focus({ preventScroll: true })
    mark(corner ?? 'move')
    if (locate) move(origin.x, origin.y)
  }
  function travel(e: PointerEvent<HTMLDivElement>) {
    const d = drag.current
    if (!d || d.id !== e.pointerId || peek) return
    const rect = e.currentTarget.getBoundingClientRect()
    const dx = e.clientX - d.start.x,
      dy = e.clientY - d.start.y
    if (d.click && Math.hypot(dx, dy) < 2) return
    d.click = false
    if (d.corner) change({ size: scaledWidth(d.size, d.corner, dx / rect.width, dy / rect.width, aspect) })
    else move(d.x + dx / rect.width, d.y + dy / rect.height)
  }
  function finish(e: PointerEvent<HTMLDivElement>) {
    const d = drag.current
    if (!d || d.id !== e.pointerId) return
    if (d.click && !peek && e.type === 'pointerup') {
      const rect = e.currentTarget.getBoundingClientRect()
      move((e.clientX - rect.left) / rect.width, (e.clientY - rect.top) / rect.height)
    }
    drag.current = null
    mark(null)
  }
  function keys(e: KeyboardEvent, resize = false) {
    if (peek || e.altKey || e.metaKey || e.ctrlKey || drag.current) return
    const step = e.shiftKey ? 10 : 1
    const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0
    const dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0
    if (dx || dy) {
      if (resize) change({ size: limit(size + (dx - dy) / 100, 0.04, 1) })
      else move(x + dx / width, y + dy / height)
    } else if (resize && (e.key === 'Home' || e.key === 'End')) change({ size: e.key === 'Home' ? 0.04 : 1 })
    else return
    e.preventDefault()
    e.stopPropagation()
  }
  return (
    <div
      className="gw-placement-layer"
      data-peek={peek}
      onPointerDown={start}
      onPointerMove={travel}
      onPointerUp={finish}
      onPointerCancel={finish}
      onLostPointerCapture={finish}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      <div
        className="gw-placement"
        data-generated={generated}
        data-active={active ?? undefined}
        style={{ left: x * 100 + '%', top: y * 100 + '%', width: boxWidth, height: boxHeight }}
      >
        <div
          className="gw-placement-center"
          ref={center}
          role="group"
          tabIndex={peek ? -1 : 0}
          aria-label="物件位置"
          aria-describedby={hint}
          aria-keyshortcuts="ArrowLeft ArrowRight ArrowUp ArrowDown"
          onKeyDown={(e) => keys(e)}
        />
        <span className="gw-placement-hint" id={hint}>
          横向 {(x * 100).toFixed(1)}%，纵向 {(y * 100).toFixed(1)}%。方向键移动一像素，按住 Shift
          移动十像素。
        </span>
        {(Object.keys(corners) as Corner[]).map((corner) => (
          <div
            className="gw-placement-handle"
            data-corner={corner}
            key={corner}
            style={{
              left: handlePosition(corner.endsWith('e'), x, boxWidth, width * factor),
              top: handlePosition(corner.startsWith('s'), y, boxHeight, height * factor),
            }}
            role="slider"
            tabIndex={peek ? -1 : 0}
            aria-label={corners[corner] + '角缩放物件'}
            aria-valuemin={4}
            aria-valuemax={100}
            aria-valuenow={Math.round(size * 1000) / 10}
            aria-valuetext={'物件宽度占底图的 ' + (size * 100).toFixed(1) + '%'}
            onKeyDown={(e) => keys(e, true)}
          />
        ))}
      </div>
    </div>
  )
}
