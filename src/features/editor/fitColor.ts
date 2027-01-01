import { monitor, onPreviewRoom } from '../../app/previewMonitor'
import type { Photo } from '../../core/model'
import { precisionBytes } from '../../engine/previewMemory'
import { fullSize } from '../../engine/fullSize'
import { precisionDisplay } from '../../engine/precision/client'
import { budgetFor, canRefineColor, residentRevision } from '../../engine/precision/input'
import { rasters } from '../../engine/rasterBudget'
import { desktop } from '../../platform/desktop'
import { clearFrame } from './inspectionQueue'
import { fitsColorBudget, limitsDetail, previewPixels } from './previewQuality'

// One displayed surface per committed working frame. PixelTile unmounts
// Preview at 1:1. Keep that canvas itself only while it is off screen.
type Grid = { width: number; height: number }
export type FitProgress = { grid: Grid; phase: 'running' | 'deferred' | 'failed' }
export function fitSurface(photo: Photo, grid: Grid, update: (next?: FitProgress) => void, report?: (image?: HTMLCanvasElement) => void) {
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
    photo, grid, publish,
    progress: (phase?: FitProgress['phase']) => update(phase && { grid, phase }),
    preference(progress?: FitProgress) {
      if (check && (!saved || verified)) return 'ready' as const
      if (progress?.grid === grid && progress.phase !== 'running') return false
      return canRefineColor(photo, true) && 'pending' as const
    },
    watch() {
      const stop = monitor?.((memory, working, background) => {
        if (saved && (background || working || !fitsColorBudget(memory, previewPixels(photo)))) drop()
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
      const timer = window.setTimeout(() => finish(false), 150)
      signal.addEventListener('abort', () => window.clearTimeout(timer))
      void check(signal).then(finish, () => finish(false))
    },
    restore(canvas: HTMLCanvasElement) {
      if (!saved || !check || !verified) return false
      if (saved.width !== grid.width || saved.height !== grid.height || !canRefineColor(photo)) {
        drop()
        return false
      }
      canvas.width = grid.width
      canvas.height = grid.height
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
async function draw(photo: Photo, canvas: HTMLCanvasElement, controller: AbortController, surface: FitSurface):
  Promise<'deferred' | 'failed' | undefined> {
  const { signal } = controller
  if (!canvas.isConnected || canvas.dataset.colorFit) return
  if (document.hidden || !document.hasFocus() || document.querySelector('dialog[open]') || fullSize.busy())
    return 'deferred'
  const { width, height } = surface.grid
  const edge = Math.max(width, height)
  if (!canRefineColor(photo, true)) return
  if (!canRefineColor(photo)) return 'deferred'
  const current = residentRevision(photo)
  const { memory, cache } = await budgetFor(photo)
  const pixels = previewPixels(photo)
  signal.throwIfAborted()
  if (!cache || !fitsColorBudget(memory, pixels) || rasters.spare(memory) < precisionBytes(pixels)) return 'deferred'
  if (!fullSize.reserve(controller)) return 'deferred'
  surface.progress('running')
  const stop = monitor?.((sample, working, background) => {
    if (working || background || !fitsColorBudget(sample, pixels)) controller.abort()
  })
  let bitmap: ImageBitmap | undefined
  try {
    signal.throwIfAborted()
    bitmap = await precisionDisplay(photo, signal, { edge })
    if (bitmap.width !== width || bitmap.height !== height || !await current(signal)) return 'failed'
    if (signal.aborted || !canvas.isConnected) return
    // Commit size and pixels together only after validating this source.
    canvas.width = width
    canvas.height = height
    canvas.getContext('2d')!.drawImage(bitmap, 0, 0)
    surface.publish(canvas, current)
  } finally {
    bitmap?.close()
    stop?.()
  }
}

export function refineFitColor(canvas: HTMLCanvasElement, surface: FitSurface) {
  const { photo } = surface
  if (canvas.dataset.colorFit || limitsDetail(desktop)) return
  const listeners = new AbortController()
  let timer = 0, running: AbortController | undefined
  let recovery: (() => void) | undefined
  const pause = () => {
    recovery?.()
    recovery = undefined
    window.clearTimeout(timer)
    if (running) {
      running.abort()
      surface.progress()
    }
    running = undefined
  }
  const run = async () => {
    const pass = running = new AbortController()
    const result = await draw(photo, canvas, pass, surface).catch(() => 'failed' as const)
    const phase = pass.signal.aborted ? 'deferred' : result
    pass.abort()
    if (running !== pass) return
    running = undefined
    // A bounded inspection may still fit when a native composite cannot.
    surface.progress(phase)
    if (phase === 'deferred' && !canvas.dataset.colorFit) {
      const pixels = previewPixels(photo)
      recovery = onPreviewRoom(memory => canRefineColor(photo, true) && fitsColorBudget(memory, pixels) &&
        rasters.spare(memory) >= precisionBytes(pixels) && document.hasFocus(), run)
    } else listeners.abort()
  }
  const schedule = () => {
    pause()
    timer = window.setTimeout(run, 350)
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
