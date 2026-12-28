import { tr } from '../../i18n/index'
import { useLayoutEffect, useMemo, useRef, useState, type PointerEvent } from 'react'
import { Maximize, Minus, Plus } from 'lucide-react'
import { applyGarment, type GarmentEdit } from '../../engine/garment'
import type { ObjectProtection } from '../../engine/garment/objectGuard'
import { garmentWeights } from '../../engine/garment/selection'
import type { Landmarks } from '../../engine/portrait/types'
import type { ObjectPoint } from '../../engine/masks/objectSelection'
import { fit, fitScale, layout, local, screen, zoomAround } from '../healing/viewport'

export type GuardView = 'mask' | 'before' | 'after'
type Props = {
  source: HTMLCanvasElement
  garment: GarmentEdit
  landmarks?: Landmarks
  protection?: ObjectProtection
  points: ObjectPoint[]
  adding: boolean
  mode: GuardView
  onPoint: (point: ObjectPoint) => void
}
function overlay(garment: GarmentEdit, landmarks?: Landmarks, preview?: ObjectProtection) {
  const canvas = document.createElement('canvas')
  canvas.width = garment.map.w
  canvas.height = garment.map.h
  const ctx = canvas.getContext('2d')!
  const frame = ctx.createImageData(canvas.width, canvas.height)
  const remaining = preview?.remaining ?? garmentWeights(garment, landmarks)
  for (let i = 0, p = 0; i < remaining.length; i++, p += 4) {
    const excluded = preview?.excluded[i] ?? 0
    const remove = excluded > 0
    frame.data[p] = remove ? 255 : 32
    frame.data[p + 1] = remove ? 114 : 206
    frame.data[p + 2] = remove ? 35 : 192
    frame.data[p + 3] = remove ? excluded * 0.65 : remaining[i] * 0.34
  }
  ctx.putImageData(frame, 0, 0)
  return canvas
}
function fabricPreview(source: HTMLCanvasElement, edit: GarmentEdit, points?: Landmarks) {
  const canvas = document.createElement('canvas')
  const scale = Math.min(1, 1280 / Math.max(source.width, source.height))
  canvas.width = Math.max(1, Math.round(source.width * scale))
  canvas.height = Math.max(1, Math.round(source.height * scale))
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height)
  ctx.putImageData(
    applyGarment(ctx.getImageData(0, 0, canvas.width, canvas.height), edit, false, points),
    0,
    0,
  )
  return canvas
}
type Drag = {
  id: number
  x: number
  y: number
  moved: boolean
  moveOnly: boolean
  decrease: boolean
  view: ReturnType<typeof layout>
}
export default function ObjectGuardView({
  source,
  garment,
  landmarks,
  protection,
  points,
  adding,
  mode,
  onPoint,
}: Props) {
  const el = useRef<HTMLCanvasElement>(null)
  const moving = useRef<Drag | null>(null)
  const [box, measure] = useState({ width: 0, height: 0 })
  const [view, update] = useState(fit)
  const dpr = Math.min(2, window.devicePixelRatio || 1)
  const frame = useMemo(() => layout(source, box, view, dpr), [source, box, view, dpr])
  const mask = useMemo(() => overlay(garment, landmarks, protection), [garment, landmarks, protection])
  const effect = mode === 'before' ? garment : mode === 'after' ? protection?.edit : undefined
  const photo = useMemo(
    () => (effect ? fabricPreview(source, effect, landmarks) : source),
    [source, effect, landmarks],
  )
  useLayoutEffect(() => {
    const canvas = el.current!
    const watch = new ResizeObserver(() => {
      const { clientWidth: width, clientHeight: height } = canvas
      if (width && height) measure({ width, height })
    })
    watch.observe(canvas)
    return () => watch.disconnect()
  }, [])
  useLayoutEffect(() => {
    if (!box.width || !box.height) return
    const canvas = el.current!
    const width = Math.round(box.width * dpr),
      height = Math.round(box.height * dpr)
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width
      canvas.height = height
    }
    const ctx = canvas.getContext('2d')!
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, box.width, box.height)
    ctx.drawImage(photo, frame.x, frame.y, frame.width, frame.height)
    if (mode !== 'mask') return
    ctx.drawImage(mask, frame.x, frame.y, frame.width, frame.height)
    ctx.lineWidth = 1.5
    for (const point of points) {
      const { x, y } = screen(point, frame)
      ctx.fillStyle = point.positive ? '#2a9963' : '#d23d4a'
      ctx.strokeStyle = '#fff'
      ctx.beginPath()
      ctx.arc(x, y, 8, 0, 2 * Math.PI)
      ctx.fill()
      ctx.stroke()
      ctx.beginPath()
      ctx.moveTo(x - 4, y)
      ctx.lineTo(x + 4, y)
      if (point.positive) {
        ctx.moveTo(x, y - 4)
        ctx.lineTo(x, y + 4)
      }
      ctx.stroke()
    }
  }, [frame, box, dpr, photo, mask, points, mode])
  function zoom(k: number, anchor = frame.center) {
    const minimum = fitScale(source, box) * dpr
    const next = Math.min(Math.max(minimum, 12), frame.scale * dpr * k)
    update(next <= minimum ? fit : zoomAround(frame, dpr, next, anchor))
  }
  useLayoutEffect(() => {
    const canvas = el.current!
    function wheel(event: WheelEvent) {
      event.preventDefault()
      const rect = canvas.getBoundingClientRect()
      zoom(
        event.deltaY < 0 ? 1.24 : 1 / 1.24,
        local({ x: event.clientX - rect.left, y: event.clientY - rect.top }, frame),
      )
    }
    canvas.addEventListener('wheel', wheel, { passive: false })
    return () => canvas.removeEventListener('wheel', wheel)
  }, [frame])
  function start(event: PointerEvent<HTMLCanvasElement>) {
    if (moving.current || event.button > 1) return
    event.preventDefault()
    event.currentTarget.focus()
    event.currentTarget.setPointerCapture(event.pointerId)
    moving.current = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      moved: false,
      moveOnly: event.button === 1,
      decrease: event.altKey || !adding,
      view: frame,
    }
  }
  function pan(event: PointerEvent<HTMLCanvasElement>) {
    const held = moving.current
    if (!held || held.id !== event.pointerId) return
    const dx = event.clientX - held.x,
      dy = event.clientY - held.y
    if (!held.moved && Math.hypot(dx, dy) < 4) return
    held.moved = true
    const { center, width, height, scale } = held.view
    update({ zoom: scale * dpr, center: { x: center.x - dx / width, y: center.y - dy / height } })
  }
  function end(event: PointerEvent<HTMLCanvasElement>) {
    const held = moving.current
    if (!held || held.id !== event.pointerId) return
    moving.current = null
    if (held.moved || held.moveOnly) return
    const box = event.currentTarget.getBoundingClientRect()
    const point = local({ x: event.clientX - box.left, y: event.clientY - box.top }, held.view)
    onPoint({ ...point, positive: !held.decrease })
  }
  return (
    <div className="gg-view">
      <canvas
        ref={el}
        tabIndex={0}
        aria-label={tr('手持物选择画面')}
        onPointerDown={start}
        onPointerMove={pan}
        onPointerUp={end}
        onLostPointerCapture={() => {
          moving.current = null
        }}
      />
      <div className="gg-zoom">
        <button aria-label={tr('缩小')} onClick={() => zoom(1 / 1.35)}>
          <Minus size={14} />
        </button>
        <span>{Math.round(frame.scale * dpr * 100)}%</span>
        <button aria-label={tr('放大')} onClick={() => zoom(1.35)}>
          <Plus size={14} />
        </button>
        <button aria-label={tr('适应窗口')} onClick={() => update(fit)}>
          <Maximize size={14} />
        </button>
      </div>
    </div>
  )
}
