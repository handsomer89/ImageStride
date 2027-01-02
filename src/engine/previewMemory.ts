import type { Memory } from './analysisSize.ts'

const GiB = 1024 ** 3
// The high precision renderer reserves the entire sensor, including
// decoder, transfers, floating-point strips, warp and output surfaces.
export const precisionBytes = (pixels: number) => pixels * 48
export const effectStep = 8 * 1024 ** 2
export const sampleInterval = 2000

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

// One desktop sample per tick. Decreases are immediate. When other programs
// give memory back, grow optional caches gradually instead of oscillating.
export function smoothMemory(previous: Memory | undefined, sample?: Memory): Memory | undefined {
  if (!sample || !Number.isFinite(sample.ramGiB) || !Number.isFinite(sample.availableGiB)
    || sample.ramGiB <= 0 || sample.availableGiB < 0) return
  const ceiling = previous?.ramGiB === sample.ramGiB ? previous.availableGiB + 0.5 : sample.ramGiB
  return { ramGiB: sample.ramGiB, availableGiB: Math.min(sample.ramGiB, sample.availableGiB, ceiling) }
}

// Ordinary RAW PNGs are optional. Quantize like the effects cache to avoid
// IPC on every small change in available RAM. The main process caps both projects.
export function rawDecodeBudget(memory: Memory | undefined, working: number, background: boolean) {
  const step = 8 * 1024 ** 2
  const share = previewHeadroom(memory, working) * 0.05
  const cap = (background ? 128 : 256) * 1024 ** 2
  return Math.floor(Math.min(background ? share / 3 : share, cap) / step) * step
}

export function effectBudget(memory: Memory | undefined, working: number, background: boolean) {
  // Optional passes only. Keep room for the actual frame and transient buffers.
  const room = background ? 0 : previewHeadroom(memory, working)
  // These are shared ceilings, never allocations per photo. Consumers charge
  // actual bytes and retain only the current plate and a short history.
  return {
    layers: Math.floor(room * 0.015),
    effects: Math.floor(room * 0.10 / effectStep) * effectStep,
  }
}

type SampleListener = (memory: Memory | undefined, working: number, background: boolean) => void
export function memoryMonitor(read: () => Promise<Memory>) {
  const clients = new Set<SampleListener>()
  let memory: Memory | undefined
  let timer: ReturnType<typeof setInterval>
  let stop: () => void
  let generation = 0
  const publish = () => {
    for (const client of clients) client(memory, working, background)
  }
  async function sample() {
    const token = ++generation
    const next = await read().catch(() => undefined)
    if (token !== generation) return
    memory = smoothMemory(memory, next)
    publish()
  }
  return (client: SampleListener) => {
    clients.add(client)
    if (clients.size === 1) {
      stop = observePreviewPressure(publish)
      void sample()
      timer = setInterval(sample, sampleInterval)
    } else client(memory, working, background)
    return () => {
      clients.delete(client)
      if (clients.size) return
      stop()
      clearInterval(timer)
      generation++
      memory = undefined
    }
  }
}
