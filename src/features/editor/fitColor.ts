import { monitor } from '../../app/previewMonitor'
import type { Photo } from '../../core/model'
import { fullSize } from '../../engine/fullSize'
import { preparePrecision } from '../../engine/precision/client'
import { budgetFor, canRefineColor, residentRevision } from '../../engine/precision/input'
import { precisionRoute } from '../../engine/precision/policy'
import { rasters } from '../../engine/rasterBudget'
import { desktop } from '../../platform/desktop'
import { fitColorCandidate, fitColorDelay, fitColorEdge, fitsColorBudget, limitsDetail } from './previewQuality'

// An optional pass on the display canvas. Do not replace the workspace's
// input, inference surfaces, gesture worker or native inspection frame.
async function draw(photo: Photo, canvas: HTMLCanvasElement, controller: AbortController) {
  const { signal } = controller
  if (!canvas.isConnected || canvas.dataset.colorFit) return
  if (document.hidden || !document.hasFocus() || document.querySelector('dialog[open]') || fullSize.busy())
    return 'defer'
  const edge = fitColorEdge(photo, canvas)
  if (!edge || !canRefineColor(photo)) return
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
      canvas.dataset.colorFit = 'true'
    }
  } finally {
    bitmap?.close()
    stop?.()
  }
}

export function refineFitColor(photo: Photo, canvas: HTMLCanvasElement, gpu?: boolean) {
  if (canvas.dataset.colorFit || !fitColorCandidate(photo) || limitsDetail(desktop) ||
      !canRefineColor(photo) || precisionRoute(photo) !== 'auto') return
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
      const result = await draw(photo, canvas, pass).catch(() => undefined)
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
