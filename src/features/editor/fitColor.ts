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
  if (document.hidden || !document.hasFocus() || document.querySelector('dialog[open]') || !canRefineColor(photo)) return
  const edge = fitColorEdge(photo, canvas)
  if (!edge) return
  const current = residentRevision(photo)
  const { memory, cache } = await budgetFor(photo)
  const pixels = photo.width * photo.height
  if (signal.aborted || !cache || !fitsColorBudget(memory, pixels) ||
      rasters.spare(memory) < pixels * 48 || !fullSize.reserve(controller)) return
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
  // A pointer down can precede the first actual edit. Preempt immediately,
  // then debounce again if the same committed view survives the gesture.
  const schedule = () => {
    pause()
    timer = window.setTimeout(() => {
      const pass = running = new AbortController()
      void draw(photo, canvas, pass).catch(() => {
        // A failed optional pass leaves the last usable frame intact.
      }).finally(() => {
        pass.abort()
        if (running === pass) listeners.abort()
      })
    }, fitColorDelay(photo, gpu))
  }
  const options = { signal: listeners.signal, capture: true, passive: true }
  for (const event of ['pointerdown', 'keydown', 'visibilitychange']) document.addEventListener(event, pause, options)
  for (const event of ['pointerup', 'pointercancel', 'keyup', 'wheel']) document.addEventListener(event, schedule, options)
  window.addEventListener('blur', pause, options)
  window.addEventListener('focus', schedule, options)
  schedule()
  return () => { pause(); listeners.abort() }
}
