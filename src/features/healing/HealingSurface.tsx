import { tr } from '../../i18n/index'
import { useImperativeHandle, useLayoutEffect, useRef, useState, type PointerEvent, type Ref } from 'react'
import { Hand, Maximize, Minus, Plus } from 'lucide-react'
import {
  brushRadius,
  healingLimits,
  type HealingPoint as Point,
  type HealingStroke,
} from '../../engine/healing/index'
import { inFrame, sourceAt, type Session } from './session'
import { drawGuides } from './guides'
import { clampReference, containsPoint } from '../../engine/healing/lasso'
import { fit, layout, local, onImage, screen, stopAtEdge, zoomAround } from './viewport'

type Drag = (
  | { kind: 'pan'; start: Point; center: Point }
  | { kind: 'paint'; stroke: HealingStroke; clipped?: boolean }
  | { kind: 'move'; pin: Point; start?: Point }
) & { id: number }
export type SurfaceHandle = {
  cancel: () => boolean
  zoom: (value: 'in' | 'out' | number) => void
  focus: () => void
}
type Props = {
  ref: Ref<SurfaceHandle>
  session: Session
  brush: Pick<HealingStroke, 'radius' | 'mode' | 'opacity' | 'feather' | 'lasso'>
  aligned: boolean
  held: boolean
  picking: boolean
  visible: boolean
  hand: boolean
  onHand: () => void
}

export default function HealingSurface({
  session,
  brush,
  held,
  picking,
  aligned,
  visible,
  hand,
  onHand,
  ref,
}: Props) {
  const {
    sample,
    last,
    frame: { raw, result, version, dirty },
  } = session
  const stage = useRef<HTMLDivElement>(null)
  const photo = useRef<HTMLCanvasElement>(null)
  const painted = useRef(-1)
  const overlay = useRef<HTMLCanvasElement>(null)
  const drag = useRef<Drag | null>(null)
  const [box, measure] = useState({ width: 1, height: 1, dpr: 1 })
  const [view, show] = useState(fit)
  const [pointer, hover] = useState<Point>()
  const frame = layout(raw, box, view, box.dpr)
  const r = brushRadius(raw, brush.radius)
  const awaiting = !!session.picking || picking || (!sample && brush.mode !== 'remove' && !brush.lasso)
  const outline =
    visible && last?.mode === brush.mode && brush.lasso && last.lasso && !session.picking && !sample
      ? last
      : undefined
  const pin =
    visible && last?.mode === brush.mode && !session.picking && (!sample || sample.anchor)
      ? (last?.source ?? undefined)
      : undefined

  function zoom(value: 'in' | 'out' | number, point = frame.center) {
    if (drag.current) return
    const scale = frame.scale * box.dpr
    show(
      zoomAround(
        frame,
        box.dpr,
        value === 'in' ? scale * 1.25 : value === 'out' ? scale / 1.25 : value,
        point,
      ),
    )
  }
  function cancel() {
    const d = drag.current
    if (!d) return false
    drag.current = null
    if (stage.current?.hasPointerCapture(d.id)) stage.current.releasePointerCapture(d.id)
    hover(undefined)
    return true
  }
  useImperativeHandle(ref, () => ({
    cancel,
    zoom,
    focus: () => stage.current?.focus({ preventScroll: true }),
  }))

  useLayoutEffect(() => {
    const node = stage.current!
    const update = () =>
      measure({
        width: Math.max(1, node.clientWidth),
        height: Math.max(1, node.clientHeight),
        dpr: window.devicePixelRatio || 1,
      })
    const obs = new ResizeObserver(update)
    obs.observe(node)
    update()
    window.addEventListener('resize', update)
    window.addEventListener('blur', cancel)
    return () => {
      obs.disconnect()
      window.removeEventListener('resize', update)
      window.removeEventListener('blur', cancel)
    }
  }, [])
  useLayoutEffect(() => {
    const node = stage.current!
    function wheel(event: WheelEvent) {
      event.preventDefault()
      const b = node.getBoundingClientRect()
      const p = onImage(local({ x: event.clientX - b.left, y: event.clientY - b.top }, frame))
      zoom(event.deltaY < 0 ? 'in' : 'out', p)
      hover(undefined)
    }
    node.addEventListener('wheel', wheel, { passive: false })
    return () => node.removeEventListener('wheel', wheel)
  })
  useLayoutEffect(() => {
    const ctx = photo.current!.getContext('2d')!
    if (!held && dirty && painted.current === version - 1)
      ctx.putImageData(result, 0, 0, dirty.x, dirty.y, dirty.w, dirty.h)
    else ctx.putImageData(held ? raw : result, 0, 0)
    painted.current = held ? -1 : version
  }, [raw, result, held, version, dirty])
  useLayoutEffect(() => {
    const canvas = overlay.current!
    const ctx = canvas.getContext('2d')!
    ctx.setTransform(box.dpr, 0, 0, box.dpr, 0, 0)
    ctx.clearRect(0, 0, box.width, box.height)
    if (held || hand) return
    const d = drag.current
    const painting = d?.kind === 'paint' ? d.stroke : undefined
    const moving = d?.kind === 'move'
    const position = pointer && inFrame(pointer) ? pointer : undefined
    const marker =
      painting?.source && position
        ? sourceAt({ point: painting.source, anchor: painting.points[0] }, position, true)
        : sample && position && !awaiting
          ? sourceAt(sample, position, aligned)
          : !sample?.anchor
            ? sample?.point
            : undefined
    drawGuides(ctx, photo.current!, frame, {
      action: painting,
      contour: !d || moving ? outline?.points : undefined,
      lasso: brush.lasso,
      cursor: moving || d?.kind === 'pan' ? undefined : position,
      picking: awaiting,
      pin: moving ? d.pin : d ? undefined : pin,
      target: last?.points[0],
      sample: moving ? undefined : marker,
      radius: painting ? brushRadius(raw, painting.radius) : r,
      feather: painting?.feather ?? brush.feather,
    })
  })

  function location(e: PointerEvent<HTMLDivElement>) {
    const bounds = e.currentTarget.getBoundingClientRect()
    return local({ x: e.clientX - bounds.left, y: e.clientY - bounds.top }, frame)
  }
  function overPin(p: Point) {
    if (!pin) return false
    const b = screen(pin, frame),
      q = screen(p, frame)
    return Math.hypot(b.x - q.x, b.y - q.y) <= 11
  }
  function overLoop(p: Point) {
    return outline && containsPoint(outline.points, p)
  }
  function begin(e: PointerEvent<HTMLDivElement>) {
    if (drag.current || !e.isPrimary || held || (e.button !== 0 && e.button !== 1)) return
    e.preventDefault()
    e.currentTarget.focus({ preventScroll: true })
    const p = location(e)
    const id = e.pointerId
    if (hand || e.button === 1) {
      drag.current = { kind: 'pan', id, start: { x: e.clientX, y: e.clientY }, center: frame.center }
    } else {
      if (!inFrame(p)) return
      if (e.altKey || session.picking) {
        session.origin(p)
        hover(undefined)
        return
      }
      if (overPin(p) && pin) drag.current = { kind: 'move', id, pin }
      else if (outline && overLoop(p))
        drag.current = { kind: 'move', id, pin: pin ?? outline.points[0], start: p }
      else if (awaiting) {
        session.origin(p)
        hover(undefined)
        return
      } else {
        const origin = sample ? sourceAt(sample, p, aligned) : undefined
        if (origin && !inFrame(origin)) {
          session.explain('样本已超出画面，请按住 Alt 重新取样。')
          return
        }
        drag.current = { kind: 'paint', id, stroke: { ...brush, points: [p], source: origin } }
        session.explain('')
      }
    }
    e.currentTarget.setPointerCapture(id)
    hover(p)
  }
  function move(e: PointerEvent<HTMLDivElement>, done = false) {
    const d = drag.current
    if (!d) {
      hover(location(e))
      return
    }
    if (d.id !== e.pointerId) return
    const requested = location(e)
    let p = onImage(requested)
    if (d.kind === 'pan') {
      show({
        ...view,
        center: {
          x: d.center.x + (d.start.x - e.clientX) / frame.width,
          y: d.center.y + (d.start.y - e.clientY) / frame.height,
        },
      })
    } else if (d.kind === 'move') {
      const point =
        d.start && last ? { x: last.points[0].x + p.x - d.start.x, y: last.points[0].y + p.y - d.start.y } : p
      d.pin = last?.lasso ? clampReference(last.points, point) : point
      if (done) session.replace(d.pin)
    } else {
      const path = d.stroke.points,
        prior = path[path.length - 1]
      if (d.clipped) p = prior
      else if (!d.stroke.lasso && !inFrame(requested)) {
        p = stopAtEdge(prior, requested)
        d.clipped = true
      }
      const distance = Math.hypot((p.x - prior.x) * raw.width, (p.y - prior.y) * raw.height)
      const spacing = d.stroke.lasso ? 0.6 : Math.max(0.6, brushRadius(raw, d.stroke.radius) * 0.1)
      if (distance > (done || d.clipped ? 0.01 : spacing)) {
        if (path.length >= healingLimits.perStroke) {
          // Thin very long gestures uniformly instead of joining a distant
          // final point to the last recorded one with an unexpected line.
          d.stroke.points = path.filter((_, i) => !(i % 2) || i === path.length - 1)
        }
        d.stroke.points.push(p)
      }
      if (done) session.append(d.stroke)
    }
    if (done) drag.current = null
    hover(done ? undefined : p)
  }
  return (
    <section className="hs-view">
      <div
        className="hs-stage"
        ref={stage}
        tabIndex={0}
        role="group"
        aria-label={tr('修复画布')}
        style={{
          cursor: hand
            ? drag.current
              ? 'grabbing'
              : 'grab'
            : held
              ? 'default'
              : pointer && (overPin(pointer) || overLoop(pointer)) && !awaiting
                ? 'move'
                : pointer && inFrame(pointer)
                  ? 'none'
                  : 'default',
        }}
        onPointerDown={begin}
        onPointerMove={(e) => move(e)}
        onPointerUp={(e) => move(e, true)}
        onPointerLeave={() => {
          if (!drag.current) hover(undefined)
        }}
        onLostPointerCapture={(e) => {
          if (drag.current?.id === e.pointerId) cancel()
        }}
        onPointerCancel={cancel}
        onContextMenu={(e) => e.preventDefault()}
      >
        <canvas
          className="hs-image"
          ref={photo}
          aria-label={tr('修复预览')}
          width={raw.width}
          height={raw.height}
          style={{
            left: frame.x,
            top: frame.y,
            width: frame.width,
            height: frame.height,
            imageRendering: frame.scale * box.dpr >= 2 ? 'pixelated' : 'auto',
          }}
        />
        <canvas
          ref={overlay}
          className="hs-overlay"
          aria-hidden="true"
          width={Math.ceil(box.width * box.dpr)}
          height={Math.ceil(box.height * box.dpr)}
        />
        {held && <span className="hs-before">{tr('修复前')}</span>}
      </div>
      <div className="hs-zoom">
        <span>
          {tr('预览')} {raw.width} × {raw.height}
        </span>
        <button aria-pressed={hand} title={tr('拖动画面（H）')} onClick={onHand}>
          <Hand size={15} />
          {tr('抓手')}
        </button>
        <i />
        <button aria-label={tr('缩小')} onClick={() => zoom('out')}>
          <Minus size={15} />
        </button>
        <output>{Math.round(frame.scale * box.dpr * 100)}%</output>
        <button aria-label={tr('放大')} onClick={() => zoom('in')}>
          <Plus size={15} />
        </button>
        <i />
        <button aria-pressed={!view.zoom} onClick={() => zoom(0)}>
          <Maximize size={14} />
          {tr('适应')}
        </button>
        <button aria-pressed={view.zoom === 1} onClick={() => zoom(1)}>
          100%
        </button>
      </div>
    </section>
  )
}
