import type { PointerEvent as ReactPointerEvent } from 'react'
import type { Point } from './layout.ts'

type Move = (p: Point) => void
type Gesture = { move: Move; finish: (p: Point) => void; cancel: () => void }
// Own the pointer, including pen contact, without starting an HTML file drag.
// Only commit the result on release. Escape, lost capture, blur and unmount
// must leave both the workspace and photo history intact.
export function capture(e: ReactPointerEvent<HTMLElement>, callbacks: Gesture) {
  const target = e.currentTarget,
    id = e.pointerId
  let ticket = 0
  let cursor: Point
  let live = true
  target.setPointerCapture(id)
  function end() {
    live = false
    cancelAnimationFrame(ticket)
    target.removeEventListener('pointermove', move)
    target.removeEventListener('pointerup', finish)
    target.removeEventListener('lostpointercapture', abort)
    target.removeEventListener('pointercancel', abort)
    window.removeEventListener('blur', abort)
    window.removeEventListener('keydown', escape, true)
    if (target.hasPointerCapture(id)) target.releasePointerCapture(id)
  }
  function move(event: PointerEvent) {
    if (event.pointerId !== id) return
    cursor = { x: event.clientX, y: event.clientY }
    if (!ticket)
      ticket = requestAnimationFrame(() => {
        ticket = 0
        callbacks.move(cursor)
      })
  }
  function finish(event: PointerEvent) {
    if (event.pointerId !== id) return
    end()
    callbacks.finish({ x: event.clientX, y: event.clientY })
  }
  function abort() {
    if (!live) return
    end()
    callbacks.cancel()
  }
  function escape(event: KeyboardEvent) {
    if (event.key === 'Escape') {
      event.stopImmediatePropagation()
      event.preventDefault()
      abort()
    }
  }
  target.addEventListener('pointermove', move)
  target.addEventListener('pointerup', finish)
  target.addEventListener('lostpointercapture', abort)
  target.addEventListener('pointercancel', abort)
  window.addEventListener('blur', abort)
  window.addEventListener('keydown', escape, true)
  return abort
}
