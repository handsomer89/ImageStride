import { useLayoutEffect, useRef, useState, type PointerEvent as ReactPointer } from 'react'
import { railTarget } from './panelOrder'

type Insert = { from: number; to: number }

// Native file drags belong to the photo importer. Keep icon movement local to
// the pressed button, and leave touch panning / long-press menus to the OS.
export function useRailDrag(move?: (from: number, to: number) => void) {
  const stop = useRef<() => void>(undefined)
  const dragged = useRef(false)
  const [insert, setInsert] = useState<Insert>()
  useLayoutEffect(() => () => stop.current?.(), [])

  function press(e: ReactPointer<HTMLButtonElement>, from: number) {
    if (!e.isPrimary || e.button !== 0) return
    stop.current?.()
    dragged.current = false
    if (!move || e.pointerType === 'touch') return
    const button = e.currentTarget
    const view = button.ownerDocument.defaultView!
    const rail = button.closest<HTMLElement>('.panel-rail')!
    const items = [...rail.querySelectorAll('button[data-panel]')]
    const { pointerId, clientX, clientY } = e
    const controller = new AbortController()
    const { signal } = controller
    let x = clientX,
      y = clientY,
      to: number | undefined,
      frame = 0

    function mark() {
      const rect = rail.getBoundingClientRect()
      const target = railTarget(
        x,
        y,
        rect,
        items.map((el) => el.getBoundingClientRect()),
      )
      if (target !== to) {
        to = target
        setInsert({ from, to })
      }
      // Holding near an end should reveal off-screen buttons without needing
      // another pointermove. Stop the loop as soon as the rail stops scrolling.
      const step = y < rect.top + 20 ? -5 : y > rect.bottom - 20 ? 5 : 0
      if (target >= 0 && step && !frame) {
        frame = requestAnimationFrame(() => {
          frame = 0
          const previous = rail.scrollTop
          rail.scrollTop += step
          if (previous !== rail.scrollTop) mark()
        })
      }
    }
    function track(p: PointerEvent) {
      if (p.pointerId !== pointerId) return
      x = p.clientX
      y = p.clientY
      if (!dragged.current && Math.hypot(x - clientX, y - clientY) < 6) return
      dragged.current = true
      mark()
    }
    function cancel() {
      controller.abort()
      cancelAnimationFrame(frame)
      if (button.hasPointerCapture(pointerId)) button.releasePointerCapture(pointerId)
      stop.current = undefined
      setInsert(undefined)
    }
    function drop(p: PointerEvent) {
      if (p.pointerId !== pointerId) return
      track(p)
      cancel()
      if (to !== undefined && to >= 0 && to !== from) move?.(from, to)
    }
    function escape(k: KeyboardEvent) {
      if (k.key !== 'Escape') return
      k.preventDefault()
      k.stopPropagation()
      dragged.current = true
      cancel()
    }
    stop.current = cancel
    button.setPointerCapture(pointerId)
    button.addEventListener('pointermove', track, { signal })
    button.addEventListener('pointerup', drop, { signal })
    button.addEventListener('pointercancel', cancel, { signal })
    button.addEventListener('lostpointercapture', cancel, { signal })
    view.addEventListener('keydown', escape, { signal, capture: true })
    view.addEventListener('blur', cancel, { signal })
    view.addEventListener('resize', cancel, { signal })
  }

  // Chromium may still send click after the drop, even when cancelled. The
  // next primary press resets the flag. Native keyboard clicks have detail 0.
  return { press, insert, ignoreClick: (detail: number) => detail > 0 && dragged.current }
}
