import type { Memory } from './analysisSize.ts'

const GiB = 1024 ** 3

// Account for other applications and the next operation before spending
// any memory on optional previews. Never treat an unknown sample as free RAM.
export function previewHeadroom(memory?: Memory, workingBytes = 0) {
  if (!memory) return 0
  const { ramGiB, availableGiB } = memory
  if (![ramGiB, availableGiB, workingBytes].every(Number.isFinite) ||
    ramGiB < 6 || availableGiB <= 0 || workingBytes < 0) return 0
  const reserve = Math.max(1.75, Math.min(5, ramGiB * 0.1))
  return Math.max(0, Math.floor((Math.min(ramGiB, availableGiB) - reserve) * GiB - workingBytes))
}

type Listener = (workingBytes: number, background: boolean) => void
const listeners = new Set<Listener>()
let working = 0
let background = false
let blurTimer: number | undefined

function notify() {
  for (const listener of listeners) listener(working, background)
}

// Foreground allocations take priority. Nested/cancelled tasks return just
// their own reservation, even when an older job finishes out of order.
export function reservePreviewMemory(bytes: number) {
  if (!Number.isSafeInteger(bytes) || bytes <= 0) return () => {}
  working += bytes
  notify()
  return () => {
    if (!bytes) return
    working -= bytes
    bytes = 0
    notify()
  }
}

function setBackground(next: boolean) {
  if (background === next) return
  background = next
  notify()
}

function focusChanged() {
  window.clearTimeout(blurTimer)
  if (document.hidden) setBackground(true)
  else if (document.hasFocus()) setBackground(false)
  else {
    // A menu or short-lived system dialog should not discard warm photos.
    blurTimer = window.setTimeout(() => setBackground(!document.hasFocus()), 850)
  }
}

export function observePreviewPressure(listener: Listener) {
  if (!listeners.size && typeof window !== 'undefined') {
    window.addEventListener('focus', focusChanged)
    window.addEventListener('blur', focusChanged)
    document.addEventListener('visibilitychange', focusChanged)
    focusChanged()
  }
  listeners.add(listener)
  listener(working, background)
  return () => {
    listeners.delete(listener)
    if (listeners.size || typeof window === 'undefined') return
    window.clearTimeout(blurTimer)
    window.removeEventListener('focus', focusChanged)
    window.removeEventListener('blur', focusChanged)
    document.removeEventListener('visibilitychange', focusChanged)
    background = false
  }
}
