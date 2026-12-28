import { tr } from '../../../i18n/index'
import { useLayoutEffect, useRef, type PointerEvent } from 'react'
import type { Crop } from '../../../core/model'
import { dragCrop, drawCrop, guideLines, handles, type Edge, type Point, type Size } from './crop'
import type { CropSession } from './useCrop'

type Drag = { id: number; edge: Edge | 'draw'; start: Crop; point: Point; anchor: Point; ratio: number }

export default function CropFrame({ session, frame }: { session: CropSession; frame: Size }) {
  const { box, grid, ratio, photo, dragging } = session
  const drag = useRef<Drag | null>(null)
  useLayoutEffect(() => {
    session.focus()
  }, [grid])
  useLayoutEffect(
    () => () => {
      dragging.current = false
    },
    [],
  )
  function begin(e: PointerEvent<HTMLDivElement>) {
    if (drag.current || !e.isPrimary || e.button !== 0) return
    e.stopPropagation()
    e.preventDefault()
    session.focus()
    const element = e.target as HTMLElement
    const bounds = e.currentTarget.getBoundingClientRect()
    const anchor = {
      x: Math.max(0, Math.min(1, (e.clientX - bounds.left) / frame.w)),
      y: Math.max(0, Math.min(1, (e.clientY - bounds.top) / frame.h)),
    }
    const edge = element === e.currentTarget ? 'draw' : ((element.dataset.edge as Edge) ?? 'move')
    // Keep the hit target as the owner. Capturing on the full image would
    // retarget double-clicks away from the selected rectangle in Chromium.
    element.setPointerCapture(e.pointerId)
    dragging.current = true
    drag.current = {
      id: e.pointerId,
      edge,
      start: box,
      anchor,
      point: { x: e.clientX, y: e.clientY },
      ratio,
    }
  }
  function move(e: PointerEvent<HTMLDivElement>) {
    const d = drag.current
    if (!d || d.id !== e.pointerId) return
    const delta = { x: (e.clientX - d.point.x) / frame.w, y: (e.clientY - d.point.y) / frame.h }
    const locked = d.ratio || (e.shiftKey ? d.start.w / d.start.h : 0)
    const next =
      d.edge === 'draw'
        ? drawCrop(d.anchor, delta, locked, frame, photo)
        : dragCrop(d.start, d.edge, delta, locked, frame, photo, e.altKey)
    if (next) session.update(next)
  }
  function end(e: PointerEvent<HTMLDivElement>, cancel = false) {
    const d = drag.current
    if (!d || d.id !== e.pointerId) return
    if (cancel) session.update(d.start)
    dragging.current = false
    drag.current = null
  }
  const w = box.w * frame.w,
    h = box.h * frame.h
  const lines = guideLines(grid, w, h)
  return (
    <div
      ref={session.frame}
      className="isv-crop-frame"
      tabIndex={0}
      role="group"
      aria-label={tr('裁剪画布')}
      aria-describedby="isv-crop-size"
      aria-keyshortcuts="Enter Escape R X O ArrowUp ArrowDown ArrowLeft ArrowRight"
      onPointerDown={begin}
      onPointerMove={move}
      onPointerUp={(event) => end(event)}
      onPointerCancel={(event) => end(event, true)}
      onLostPointerCapture={(event) => end(event)}
    >
      <div
        className="isv-selection"
        style={{ left: box.x * frame.w, top: box.y * frame.h, width: w, height: h }}
        onDoubleClick={(event) => {
          if (event.button === 0 && event.target === event.currentTarget) session.apply()
        }}
      >
        {grid !== 'off' && (
          <svg className="isv-crop-lines" data-grid={grid} aria-hidden="true">
            <path d={lines.map(([x1, y1, x2, y2]) => `M${x1} ${y1}L${x2} ${y2}`).join(' ')} />
            {lines.map(([x1, y1, x2, y2], index) => (
              <line key={index} x1={x1} y1={y1} x2={x2} y2={y2} />
            ))}
          </svg>
        )}
        {handles.map((edge) => (
          <i key={edge} data-edge={edge} />
        ))}
      </div>
    </div>
  )
}
