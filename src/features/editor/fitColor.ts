import { monitor } from '../../app/previewMonitor'
import type { Photo } from '../../core/model'
import { fullSize } from '../../engine/fullSize'
import { preparePrecision } from '../../engine/precision/client'
import { budgetFor, canRefineColor, residentRevision } from '../../engine/precision/input'
import { precisionRoute } from '../../engine/precision/policy'
import { rasters } from '../../engine/rasterBudget'
import { desktop } from '../../platform/desktop'
import { clearFrame } from './inspectionQueue'
import { fitColorCandidate, fitColorDelay, fitColorEdge, fitsColorBudget, limitsDetail } from './previewQuality'

// One displayed surface per committed working frame. PixelTile unmounts
// Preview at 1:1. Keep that canvas itself only while it is off screen.
export function fitSurface(photo: Photo, report?: (image?: HTMLCanvasElement) => void) {
  let saved: HTMLCanvasElement | undefined
  let unpin: (() => void) | undefined
  let check: ReturnType<typeof residentRevision> | undefined
  let pending: AbortController | undefined
  let verified = false
  function release() {
    unpin?.()
    unpin = undefined
    if (saved && !saved.isConnected) clearFrame(saved)
    saved = undefined
    verified = false
  }
  function drop() {
    release()
    if (check) report?.()
    check = undefined
  }
  function publish(canvas: HTMLCanvasElement, valid: ReturnType<typeof residentRevision>) {
    if (saved) release()
    check = valid
    canvas.dataset.colorFit = 'true'
    report?.(canvas)
  }
  return {
    publish,
    get calibrated() { return !!check && (!saved || verified) },
    watch() {
      const stop = monitor?.((memory, working, background) => {
        if (saved && (background || working || !fitsColorBudget(memory, photo.width * photo.height))) drop()
      })
      return () => { pending?.abort(); stop?.(); drop() }
    },
    park(canvas: HTMLCanvasElement) {
      if (!check || !canvas.dataset.colorFit || saved) return
      saved = canvas
      unpin = rasters.retain(canvas.width * canvas.height * 4)
    },
    // Check the actual file revision, not just its project id. A later
    // gesture takes precedence over an outstanding fit command.
    returnToFit(show: () => void) {
      if (!saved || !check) return show()
      pending?.abort()
      const controller = pending = new AbortController()
      const { signal } = controller
      for (const event of ['pointerdown', 'keydown', 'wheel'])
        document.addEventListener(event, () => controller.abort(), { signal, capture: true, passive: true })
      const finish = (valid: boolean) => {
        if (signal.aborted) return
        controller.abort()
        if (valid && saved) verified = true
        else drop()
        show()
      }
      // Never strand navigation on a stalled file or network volume.
      const timer = window.setTimeout(() => finish(false), 1500)
      signal.addEventListener('abort', () => window.clearTimeout(timer))
      void check(signal).then(finish, () => finish(false))
    },
    restore(canvas: HTMLCanvasElement) {
      if (!saved || !check) return false
      // Panning out of a native rectangle can show the proxy again before
      // the user requests Fit. Its histogram must follow the visible image.
      if (!verified) {
        report?.()
        return false
      }
      if (saved.width !== canvas.width || saved.height !== canvas.height || !canRefineColor(photo)) {
        drop()
        return false
      }
      canvas.getContext('2d', { willReadFrequently: true })!.drawImage(saved, 0, 0)
      release()
      publish(canvas, check)
      return true
    },
  }
}

export type FitSurface = ReturnType<typeof fitSurface>

// An optional pass on the display canvas. Do not replace the workspace's
// input, inference surfaces, gesture worker or native inspection frame.
async function draw(photo: Photo, canvas: HTMLCanvasElement, controller: AbortController, surface: FitSurface) {
  const { signal } = controller
  if (!canvas.isConnected || canvas.dataset.colorFit) return
  if (document.hidden || !document.hasFocus() || document.querySelector('dialog[open]') || fullSize.busy())
    return 'defer'
  const edge = fitColorEdge(photo, canvas)
  if (!edge) return
  if (!canRefineColor(photo)) return canRefineColor(photo, true) ? 'defer' : undefined
  const current = residentRevision(photo)
  const { memory, cache } = await budgetFor(photo)
  const pixels = photo.width * photo.height
  if (signal.aborted || !cache || !fitsColorBudget(memory, pixels) ||
      rasters.spare(memory) < pixels * 48 || !fullSize.reserve(controller)) return 'defer'
  // Automatic + idle requests an interruptible copy of the resident RAW.
  // A miss cannot decode again or borrow the only sensor buffer.
  const stop = monitor?.((sample, working, background) => {
    if (working || background || !fitsColorBudget(sample, pixels)) controller.abort()
  })
  let bitmap: ImageBitmap | undefined
  try {
    signal.throwIfAborted()
    const frame = await preparePrecision(photo, edge, signal, { idle: true })
    try {
      if (frame.width !== canvas.width || frame.height !== canvas.height) return
      bitmap = await frame.display(signal)
    } finally { frame.release() }
    if (await current(signal) && !signal.aborted && canvas.isConnected) {
      canvas.getContext('2d')!.drawImage(bitmap, 0, 0)
      surface.publish(canvas, current)
    }
  } finally {
    bitmap?.close()
    stop?.()
  }
}

export function refineFitColor(photo: Photo, canvas: HTMLCanvasElement, surface: FitSurface, gpu?: boolean) {
  if (canvas.dataset.colorFit || !fitColorCandidate(photo) || limitsDetail(desktop) ||
      !canRefineColor(photo, true) || precisionRoute(photo) !== 'auto') return
  const listeners = new AbortController()
  let timer = 0, running: AbortController | undefined
  const pause = () => {
    window.clearTimeout(timer)
    running?.abort()
    running = undefined
  }
  const delay = fitColorDelay(photo, gpu)
  const queue = (attempt: number) => {
    timer = window.setTimeout(async () => {
      const pass = running = new AbortController()
      const result = await draw(photo, canvas, pass, surface).catch(() => undefined)
      // Pressure or a foreground job may abort a pass without changing the view.
      // Read the reason before releasing our reservation, which also aborts it.
      const deferred = result === 'defer' || pass.signal.aborted
      pass.abort()
      if (running !== pass) return
      running = undefined
      if (!deferred || canvas.dataset.colorFit) listeners.abort()
      else if (attempt < 2) queue(attempt + 1)
    }, delay * 2 ** attempt)
  }
  // Only a new gesture or a return to the foreground resets the backoff.
  const schedule = () => {
    pause()
    queue(0)
  }
  const options = { signal: listeners.signal, capture: true, passive: true }
  document.addEventListener('visibilitychange', () => document.hidden ? pause() : schedule(), options)
  for (const event of ['pointerdown', 'keydown']) document.addEventListener(event, pause, options)
  for (const event of ['pointerup', 'pointercancel', 'keyup', 'wheel']) document.addEventListener(event, schedule, options)
  window.addEventListener('blur', pause, options)
  window.addEventListener('focus', schedule, options)
  schedule()
  return () => { pause(); listeners.abort() }
}
