import { useLayoutEffect, useRef, useState } from 'react'
import type { MouseEvent } from 'react'
import { Check, Eye, ImagePlus, Maximize, Minus, Plus, RotateCcw, X } from 'lucide-react'
import './viewer.css'
import type { MaskPoint } from '../../engine/masks/brush'
import type { Warp } from '../../engine/liquify'
import { hitLayer, renderLayers, type Layer } from '../../engine/layers'

import type { Crop } from '../../core/model'

type ViewerProps = {
  layers?: Layer[]
  onLayerDrag?: (next: Layer, done: boolean) => void
  guides?: boolean
  original: HTMLCanvasElement
  edited: HTMLCanvasElement
  alternative?: HTMLCanvasElement
  effectLabel?: string
  alternativeLabel?: string
  pin?: {
    kind: 'light' | 'focus' | 'white'
    position?: Point
    move: (x: number, y: number, done: boolean) => void
  }
  reference?: HTMLCanvasElement
  width: number
  height: number
  filename: string
  crop: Crop | null
  mode: 'single' | 'compare' | 'reference'
  tool: 'hand' | 'crop' | 'heal' | 'liquify'
  onPaint?: (points: MaskPoint[], done: boolean) => void
  onWarp: (path: Warp[], final: boolean) => void
  showOriginal: boolean
  onCrop: (crop: Crop | null) => void
  onCancel: () => void
  onHeal: (x: number, y: number, radius: number) => void
  onPickReference: () => void
  revision: number
}

type Size = { w: number; h: number }
type Point = { x: number; y: number }
type View = Point & { zoom: number }
const full = { x: 0, y: 0, w: 1, h: 1 }
const fit = { x: 0.5, y: 0.5, zoom: 1 }
const limit = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v))
const inside = (p: Point) => p.x >= 0 && p.y >= 0 && p.x <= 1 && p.y <= 1

function fitScale(pane: Size, photo: Size) {
  return Math.min(Math.max(1, pane.w - 40) / photo.w, Math.max(1, pane.h - 40) / photo.h)
}

// The two panes share a normalized focus and magnification relative to "fit".
// Different image aspect ratios and different preview resolutions are allowed.
function frameAt(pane: Size, photo: Size, view: View) {
  const scale = fitScale(pane, photo) * view.zoom
  const w = photo.w * scale
  const h = photo.h * scale
  return { x: pane.w / 2 - view.x * w, y: pane.h / 2 - view.y * h, w, h }
}

function zoomAt(current: View, nextZoom: number, anchor: Point): View {
  if (nextZoom <= 1) return { ...fit, zoom: nextZoom }
  const t = current.zoom / nextZoom
  return {
    zoom: nextZoom,
    x: limit(anchor.x + (current.x - anchor.x) * t, 0, 1),
    y: limit(anchor.y + (current.y - anchor.y) * t, 0, 1),
  }
}

function localPoint(event: MouseEvent, frame: Crop) {
  const bounds = event.currentTarget.getBoundingClientRect()
  return {
    x: (event.clientX - bounds.left - frame.x) / frame.w,
    y: (event.clientY - bounds.top - frame.y) / frame.h,
  }
}

// Only refresh the pixel buffer on actual edits. Pan and zoom just transform it.
function Preview({
  image,
  crop,
  revision,
  layers,
}: {
  image: HTMLCanvasElement
  crop: Crop
  revision: number
  layers?: Layer[]
}) {
  const ref = useRef<HTMLCanvasElement>(null)
  const { x, y, w, h } = crop
  useLayoutEffect(() => {
    const canvas = ref.current!
    const iw = image.width
    const ih = image.height
    if (!iw || !ih) return
    canvas.width = Math.max(1, Math.round(iw * w))
    canvas.height = Math.max(1, Math.round(ih * h))
    canvas
      .getContext('2d')!
      .drawImage(image, x * iw, y * ih, w * iw, h * ih, 0, 0, canvas.width, canvas.height)
    if (layers?.length) renderLayers(canvas, layers)
  }, [image, x, y, w, h, revision, layers])
  return <canvas ref={ref} />
}

const handles = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']

// Preserve the opposite corner (edge midpoint for edge handles) when resizing.
// ratio is already corrected for the source photograph's aspect ratio.
function moveCrop(start: Crop, edge: string, delta: Point, ratio: number, frame: Size): Crop {
  if (edge === 'move') {
    return {
      ...start,
      x: limit(start.x + delta.x, 0, 1 - start.w),
      y: limit(start.y + delta.y, 0, 1 - start.h),
    }
  }
  const sx = edge.includes('e') ? 1 : edge.includes('w') ? -1 : 0
  const sy = edge.includes('s') ? 1 : edge.includes('n') ? -1 : 0
  const ax = start.x + ((1 - sx) * start.w) / 2
  const ay = start.y + ((1 - sy) * start.h) / 2
  const max = (a: number, sign: number) => (sign > 0 ? 1 - a : sign < 0 ? a : 2 * Math.min(a, 1 - a))
  const maxW = max(ax, sx)
  const maxH = max(ay, sy)
  const minW = Math.min(28 / frame.w, start.w)
  const minH = Math.min(28 / frame.h, start.h)
  let w = start.w + sx * delta.x
  let h = start.h + sy * delta.y
  if (ratio) {
    const target = !sx ? h * ratio : !sy ? w : (w + h * ratio) / 2
    w = limit(target, Math.max(minW, minH * ratio), Math.min(maxW, maxH * ratio))
    h = w / ratio
  } else {
    w = limit(w, minW, maxW)
    h = limit(h, minH, maxH)
  }
  return { x: ax - ((1 - sx) * w) / 2, y: ay - ((1 - sy) * h) / 2, w, h }
}

function CropFrame({
  value,
  frame,
  ratio,
  onChange,
}: {
  value: Crop
  frame: Size
  ratio: number
  onChange: (crop: Crop) => void
}) {
  const drag = useRef<{ id: number; start: Crop; edge: string; point: Point } | null>(null)
  return (
    <div
      className="isv-selection"
      style={{
        left: value.x * frame.w,
        top: value.y * frame.h,
        width: value.w * frame.w,
        height: value.h * frame.h,
      }}
      onPointerDown={(e) => {
        if (drag.current || e.button !== 0) return
        e.stopPropagation()
        e.currentTarget.setPointerCapture(e.pointerId)
        drag.current = {
          id: e.pointerId,
          point: { x: e.clientX, y: e.clientY },
          start: value,
          edge: (e.target as HTMLElement).dataset.edge || 'move',
        }
      }}
      onPointerMove={(e) => {
        const d = drag.current
        if (!d || d.id !== e.pointerId) return
        const delta = { x: (e.clientX - d.point.x) / frame.w, y: (e.clientY - d.point.y) / frame.h }
        onChange(moveCrop(d.start, d.edge, delta, ratio, frame))
      }}
      onLostPointerCapture={() => {
        drag.current = null
      }}
    >
      {handles.map((edge) => (
        <i key={edge} data-edge={edge} />
      ))}
    </div>
  )
}

const ratios: Record<string, number> = {
  自由比例: 0,
  原图比例: 1,
  '1:1': 1,
  '3:2': 3 / 2,
  '2:3': 2 / 3,
  '4:3': 4 / 3,
  '3:4': 3 / 4,
  '4:5': 4 / 5,
  '5:4': 5 / 4,
  '16:9': 16 / 9,
  '9:16': 9 / 16,
}

export default function Viewer(props: ViewerProps) {
  // Drafts belong to one image and are discarded on cancel or image switch.
  return (
    <Workspace
      {...props}
      key={JSON.stringify([props.filename, props.width, props.height, props.tool === 'crop', props.crop])}
    />
  )
}

function Workspace(props: ViewerProps) {
  const {
    original,
    edited,
    reference,
    width,
    height,
    filename,
    tool,
    revision,
    showOriginal,
    onCrop,
    onCancel,
    onHeal,
    onPickReference,
  } = props
  const cropping = tool === 'crop'
  const mode = cropping ? 'single' : props.mode
  const crop = cropping ? full : (props.crop ?? full)
  const [draft, setDraft] = useState(props.crop ?? full)
  const [aspect, setAspect] = useState('自由比例')
  const ratioFor = (key: string) => (key === '原图比例' ? 1 : (ratios[key] * height) / width)
  const [peek, setPeek] = useState(false)
  const [brush, setBrush] = useState(32)
  const [diameter, setDiameter] = useState(130)
  const warping = tool === 'liquify'
  const painting = !!props.onPaint && !cropping && tool === 'hand'
  const [paintSize, setPaintSize] = useState(48)
  const paint = useRef<{ id: number; points: MaskPoint[] } | null>(null)
  const brushWidth = painting ? paintSize : warping ? diameter : brush
  const stroke = useRef<{ id: number; last: Point; path: Warp[] } | null>(null)
  const positioning = useRef<{ id: number; point: Point } | null>(null)
  const layerDrag = useRef<{ id: number; offset: Point; layer: Layer } | null>(null)
  const [view, setView] = useState(fit)
  const [area, setArea] = useState({ w: 0, h: 0 })
  const viewport = useRef<HTMLDivElement>(null)
  const cursor = useRef<HTMLSpanElement>(null)
  const pan = useRef<{ pointer: number; view: View; point: Point } | null>(null)
  // Avoid placing only the right-hand image at a half CSS pixel. Chromium
  // resamples that pane again, making identical details look softer.
  const divider = area.w % 2 === 0 ? 2 : 1
  const pane = { w: mode === 'single' ? area.w : (area.w - divider) / 2, h: area.h }
  const size = { w: width * crop.w, h: height * crop.h }
  const base = fitScale(pane, size)
  const percent = Math.round(view.zoom * base * 100)
  const visible = cropping ? draft : crop
  const dimensions = `${Math.max(1, Math.round(visible.w * width))} × ${Math.max(1, Math.round(visible.h * height))}`
  const scaleHint =
    original.width < width || original.height < height
      ? '按原片尺寸显示，画面细节受预览分辨率限制'
      : '按原片尺寸显示'
  const originalVisible = showOriginal || peek

  useLayoutEffect(() => {
    const el = viewport.current!
    const update = () => setArea({ w: el.clientWidth, h: el.clientHeight })
    const observer = new ResizeObserver(update)
    observer.observe(el)
    update()
    const blockScroll = (e: globalThis.WheelEvent) => e.preventDefault()
    el.addEventListener('wheel', blockScroll, { passive: false })
    return () => {
      observer.disconnect()
      el.removeEventListener('wheel', blockScroll)
    }
  }, [])

  function applyCrop() {
    onCrop(draft.w >= 1 - 1e-8 && draft.h >= 1 - 1e-8 ? null : draft)
  }

  function selectRatio(key: string) {
    setAspect(key)
    const r = ratioFor(key)
    if (!r) return
    const w = Math.min(1, r)
    const h = w / r
    setDraft({
      x: limit(draft.x + (draft.w - w) / 2, 0, 1 - w),
      y: limit(draft.y + (draft.h - h) / 2, 0, 1 - h),
      w,
      h,
    })
  }

  function zoom(factor: number, point: Point = view) {
    const next = limit(view.zoom * factor, Math.min(1 / base, 1) / 4, Math.max(8 / base, 2))
    setView(zoomAt(view, next, point))
  }

  function renderPane(side: 'left' | 'right') {
    const primary = side === 'right'
    const isRef = !primary && mode === 'reference'
    const alternate = !primary && mode === 'compare' && !originalVisible && props.alternative
    const useOriginal = (!primary && !alternate) || originalVisible
    const image = isRef ? reference : useOriginal ? original : alternate || edited
    const pin = primary && tool === 'hand' && !useOriginal && !painting ? props.pin : undefined
    const location = pin?.position && {
      x: (pin.position.x - crop.x) / crop.w,
      y: (pin.position.y - crop.y) / crop.h,
    }
    const toFull = (p: Point) => ({
      x: crop.x + limit(p.x, 0, 1) * crop.w,
      y: crop.y + limit(p.y, 0, 1) * crop.h,
    })
    const healing = primary && (tool === 'heal' || warping || painting) && !originalVisible
    const frame = frameAt(pane, isRef && image ? { w: image.width, h: image.height } : size, view)
    if (mode !== 'single') {
      frame.x = Math.round(frame.x)
      frame.y = Math.round(frame.y)
    }
    const label = isRef
      ? '参考图'
      : useOriginal
        ? '原图'
        : alternate
          ? (props.alternativeLabel ?? '经典祛瑕')
          : (props.effectLabel ?? '效果图')
    const hideCursor = () => {
      if (primary && cursor.current) cursor.current.hidden = true
    }

    return (
      <div
        className="isv-pane"
        key={side}
        aria-label={label}
        data-action={pin ? 'place' : healing ? 'heal' : cropping ? 'crop' : 'pan'}
        onWheel={(e) => {
          if (cropping || stroke.current) return
          const point = localPoint(e, frame)
          const delta = limit(e.deltaY * (e.deltaMode ? 18 : 1), -220, 220)
          zoom(Math.exp(-delta * 0.002), inside(point) ? point : view)
        }}
        onDoubleClick={(e) => {
          if (healing || pin || cropping || e.button !== 0) return
          setView(percent === 100 ? fit : zoomAt(view, 1 / base, localPoint(e, frame)))
        }}
        onPointerDown={(e) => {
          if (cropping || (e.button !== 0 && e.button !== 1) || !image) return
          e.preventDefault()
          const p = localPoint(e, frame)
          if (pin && e.button === 0) {
            if (!inside(p)) return
            const point = toFull(p)
            if (pin.kind === 'light') {
              e.currentTarget.setPointerCapture(e.pointerId)
              positioning.current = { id: e.pointerId, point }
              pin.move(point.x, point.y, false)
            } else pin.move(point.x, point.y, true)
            return
          }
          if (primary && tool === 'hand' && !useOriginal && props.onLayerDrag && props.layers && inside(p)) {
            const layer = hitLayer(props.layers, p.x, p.y, size.w, size.h)
            if (layer) {
              e.currentTarget.setPointerCapture(e.pointerId)
              layerDrag.current = { id: e.pointerId, offset: { x: p.x - layer.x, y: p.y - layer.y }, layer }
              return
            }
          }
          if (healing && e.button === 0) {
            if (inside(p)) {
              if (painting) {
                e.currentTarget.setPointerCapture(e.pointerId)
                const points = [
                  {
                    x: crop.x + p.x * crop.w,
                    y: crop.y + p.y * crop.h,
                    r: (paintSize * crop.w) / (2 * frame.w),
                  },
                ]
                paint.current = { id: e.pointerId, points }
                props.onPaint?.(points, false)
              } else if (warping) {
                e.currentTarget.setPointerCapture(e.pointerId)
                stroke.current = { id: e.pointerId, last: p, path: [] }
              } else onHeal(crop.x + p.x * crop.w, crop.y + p.y * crop.h, (brush * crop.w) / (2 * frame.w))
            }
            return
          }
          if (view.zoom <= 1 || pan.current) return
          e.currentTarget.setPointerCapture(e.pointerId)
          pan.current = { pointer: e.pointerId, view, point: { x: e.clientX, y: e.clientY } }
          hideCursor()
        }}
        onPointerMove={(e) => {
          if (pin && positioning.current?.id === e.pointerId) {
            const point = toFull(localPoint(e, frame))
            positioning.current.point = point
            pin.move(point.x, point.y, false)
            return
          }
          const move = layerDrag.current
          if (move?.id === e.pointerId) {
            const p = localPoint(e, frame)
            move.layer = {
              ...move.layer,
              x: limit(p.x - move.offset.x, 0, 1),
              y: limit(p.y - move.offset.y, 0, 1),
            }
            props.onLayerDrag?.(move.layer, false)
            return
          }
          const d = pan.current
          if (d && d.pointer === e.pointerId) {
            setView({
              zoom: d.view.zoom,
              x: limit(d.view.x - (e.clientX - d.point.x) / frame.w, 0, 1),
              y: limit(d.view.y - (e.clientY - d.point.y) / frame.h, 0, 1),
            })
          } else if (healing && cursor.current) {
            const p = localPoint(e, frame)
            const marks = paint.current
            if (marks?.id === e.pointerId && inside(p)) {
              const next = {
                x: crop.x + p.x * crop.w,
                y: crop.y + p.y * crop.h,
                r: (paintSize * crop.w) / (2 * frame.w),
              }
              const last = marks.points[marks.points.length - 1]
              if (
                Math.hypot(((last.x - next.x) * frame.w) / crop.w, ((last.y - next.y) * frame.h) / crop.h) >=
                1
              ) {
                marks.points.push(next)
                props.onPaint?.(marks.points, false)
              }
            }
            const trail = stroke.current
            if (trail?.id === e.pointerId && inside(p)) {
              const dx = p.x - trail.last.x,
                dy = p.y - trail.last.y
              const delta = Math.hypot(dx * frame.w, dy * frame.h)
              if (delta >= Math.max(2, diameter * 0.04)) {
                const n = Math.min(12, Math.ceil(delta / (diameter * 0.16)))
                for (let i = 0; i < n; i++)
                  trail.path.push({
                    x: crop.x + (trail.last.x + (dx * i) / n) * crop.w,
                    y: crop.y + (trail.last.y + (dy * i) / n) * crop.h,
                    r: (diameter * crop.w) / (2 * frame.w),
                    dx: (dx * crop.w) / n,
                    dy: (dy * crop.h) / n,
                  })
                trail.last = p
                props.onWarp(trail.path, false)
              }
            }
            cursor.current.hidden = !inside(p)
            cursor.current.style.left = frame.x + p.x * frame.w + 'px'
            cursor.current.style.top = frame.y + p.y * frame.h + 'px'
          }
        }}
        onPointerLeave={hideCursor}
        onLostPointerCapture={(e) => {
          if (positioning.current?.id === e.pointerId) {
            const { point } = positioning.current
            positioning.current = null
            props.pin?.move(point.x, point.y, true)
          }
          if (layerDrag.current?.id === e.pointerId) {
            props.onLayerDrag?.(layerDrag.current.layer, true)
            layerDrag.current = null
          }
          pan.current = null
          if (paint.current?.id === e.pointerId) {
            const points = paint.current.points
            paint.current = null
            props.onPaint?.(points, true)
          }
          if (stroke.current?.id === e.pointerId) {
            const path = stroke.current.path
            stroke.current = null
            if (path.length) props.onWarp(path, true)
          }
        }}
      >
        {image && (
          <div className="isv-photo" style={{ width: frame.w, height: frame.h, left: frame.x, top: frame.y }}>
            <Preview
              image={image}
              revision={revision}
              crop={isRef ? full : crop}
              layers={!useOriginal && !cropping ? props.layers : undefined}
            />
            {location && inside(location) && (
              <i
                aria-hidden="true"
                className="isv-pin"
                style={{ left: location.x * 100 + '%', top: location.y * 100 + '%' }}
              />
            )}
            {props.guides && !cropping && <div className="thirds" />}
            {cropping && (
              <CropFrame value={draft} ratio={ratioFor(aspect)} frame={frame} onChange={setDraft} />
            )}
          </div>
        )}
        {isRef ? (
          <button
            type="button"
            className={image ? 'isv-tag' : 'isv-placeholder'}
            onPointerDown={(e) => e.stopPropagation()}
            onDoubleClick={(e) => e.stopPropagation()}
            onClick={onPickReference}
          >
            <ImagePlus size={15} />
            {image ? '更换参考图' : '选择参考图'}
          </button>
        ) : (
          (mode !== 'single' || originalVisible) && <span className="isv-tag">{label}</span>
        )}
        {healing && (
          <span
            hidden
            ref={cursor}
            className="isv-cursor"
            style={{ width: brushWidth, height: brushWidth }}
          />
        )}
      </div>
    )
  }

  return (
    <div className="isv-viewer">
      <div className="isv-viewport" ref={viewport} style={{ gap: divider }}>
        {mode !== 'single' && renderPane('left')}
        {renderPane('right')}
      </div>
      {props.pin && (
        <div className="isv-options isv-brush isv-hint">
          <span>
            {
              {
                light: '在画面上点击或拖动光源',
                focus: '点击要保持清晰的区域',
                white: '点击中性灰区域校正白平衡',
              }[props.pin.kind]
            }
          </span>
          <button type="button" onClick={onCancel} aria-label="结束画布定位">
            <X size={15} />
          </button>
        </div>
      )}
      {(tool === 'heal' || warping || painting) && (
        <div className="isv-options isv-brush">
          <label>
            {painting ? '选区笔径' : warping ? '推拉笔径' : '点修笔径'}
            <input
              type="range"
              min={warping ? 25 : 6}
              max={warping || painting ? 360 : 160}
              value={brushWidth}
              onChange={(e) =>
                (painting ? setPaintSize : warping ? setDiameter : setBrush)(Number(e.target.value))
              }
            />
          </label>
          <span>{brushWidth} px</span>
          <button
            type="button"
            title={painting ? '结束选区笔刷' : warping ? '结束液化' : '结束点修'}
            onClick={onCancel}
          >
            <Check size={16} />
          </button>
        </div>
      )}
      <div className="isv-footer">
        <div className="isv-meta">
          <span title={filename}>{filename}</span>
          <span>{dimensions}</span>
        </div>
        <div className="isv-options">
          {cropping ? (
            <>
              <select aria-label="裁剪比例" value={aspect} onChange={(e) => selectRatio(e.target.value)}>
                {Object.keys(ratios).map((key) => (
                  <option key={key}>{key}</option>
                ))}
              </select>
              <button
                type="button"
                title="重置裁剪"
                onClick={() => {
                  setAspect('自由比例')
                  setDraft(full)
                }}
              >
                <RotateCcw size={14} />
              </button>
              <i />
              <button type="button" onClick={onCancel}>
                <X size={14} />
                取消
              </button>
              <button type="button" className="isv-apply" onClick={applyCrop}>
                <Check size={14} />
                应用
              </button>
            </>
          ) : (
            <>
              <button type="button" title="缩小" onClick={() => zoom(0.8)}>
                <Minus size={15} />
              </button>
              <output>{percent}%</output>
              <button type="button" title="放大" onClick={() => zoom(1.25)}>
                <Plus size={15} />
              </button>
              <i />
              <button type="button" title="适应窗口" onClick={() => setView(fit)}>
                <Maximize size={13} />
                适应
              </button>
              <button type="button" title={scaleHint} onClick={() => setView(zoomAt(view, 1 / base, view))}>
                100%
              </button>
              <i />
              <button
                type="button"
                title="按住查看原图"
                aria-pressed={originalVisible}
                onPointerDown={(e) => {
                  if (e.button !== 0) return
                  e.currentTarget.setPointerCapture(e.pointerId)
                  setPeek(true)
                }}
                onLostPointerCapture={() => setPeek(false)}
                onKeyDown={(e) => {
                  if (e.key === ' ' || e.key === 'Enter') {
                    e.preventDefault()
                    e.stopPropagation()
                    setPeek(true)
                  }
                }}
                onKeyUp={() => setPeek(false)}
                onBlur={() => setPeek(false)}
              >
                <Eye size={15} />
                原图
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
