import { monitor } from '../../app/previewMonitor'
import { sizeOf, type Photo } from '../../core/model'
import { byteCandidate, canReadByte, byteRevision, readByte } from '../../engine/byteResident'
import { canvas as makeCanvas } from '../../engine/render'
import { renderExport } from '../../engine/workerClient'
import { fullSize } from '../../engine/fullSize'
import { preparePrecision } from '../../engine/precision/client'
import { budgetFor, canRefineColor, residentRevision } from '../../engine/precision/input'
import { precisionRoute } from '../../engine/precision/policy'
import { rasters } from '../../engine/rasterBudget'
import { desktop } from '../../platform/desktop'
import { clearFrame } from './inspectionQueue'
import { fitColorDelay, fitsColorBudget, limitsDetail } from './previewQuality'

// One displayed surface per committed working frame. PixelTile unmounts
// Preview at 1:1. Keep that canvas itself only while it is off screen.
const hasSource = (photo: Photo, warm = false) => byteCandidate(photo)
  ? canReadByte(photo, warm) : canRefineColor(photo, warm)

type Grid = { width: number; height: number }
export function fitSurface(photo: Photo, grid: Grid, fallback: (grid: Grid) => void, report?: (image?: HTMLCanvasElement) => void) {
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
    grid, publish,
    fallback: () => fallback(grid),
    preference(unavailable?: Grid) {
      if (check && (!saved || verified)) return 'ready' as const
      return grid !== unavailable && hasSource(photo, true) && 'pending' as const
    },
    watch() {
      const stop = monitor?.((memory, working, background) => {
        if (saved && (background || working || !fitsColorBudget(memory, photo.width * photo.height))) drop()
      })
      return () => { pending?.abort(); stop?.(); drop() }
    },
    park(canvas: HTMLCanvasElement) {
      if (!check || !canvas.dataset.colorFit || saved) return
      saved = canvas
      report?.()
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
      if (!verified) return false
      if (saved.width !== grid.width || saved.height !== grid.height || !hasSource(photo)) {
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
async function draw(photo: Photo, canvas: HTMLCanvasElement, controller: AbortController, surface: FitSurface) {
  const { signal } = controller
  if (!canvas.isConnected || canvas.dataset.colorFit) return
  if (document.hidden || !document.hasFocus() || document.querySelector('dialog[open]') || fullSize.busy())
    return 'defer'
  const { width, height } = surface.grid
  const edge = Math.max(width, height)
  if (!hasSource(photo, true)) return
  const byte = byteCandidate(photo)
  if (!byte && !hasSource(photo)) return 'defer'
  let current = byte ? byteRevision(photo) : residentRevision(photo)
  const { memory, cache } = await budgetFor(photo)
  const pixels = photo.width * photo.height
  signal.throwIfAborted()
  if (!cache || !fitsColorBudget(memory, pixels) || rasters.spare(memory) < pixels * 48) {
    // Direct display and bounded regions can fit even when a native
    // composite would exceed the budget. Let inspection check its own limit.
    surface.fallback()
    return 'defer'
  }
  if (!fullSize.reserve(controller)) return 'defer'
  // Automatic + idle copies a resident RGB16 source or borrows the
  // selected immutable byte bitmap. A preloaded ordinary proxy may admit
  // one verified original read; pressure eviction never restarts decoding.
  const stop = monitor?.((sample, working, background) => {
    if (working || background || !fitsColorBudget(sample, pixels)) controller.abort()
  })
  let bitmap: ImageBitmap | undefined
  try {
    signal.throwIfAborted()
    if (byte) {
      const input = await readByte(photo, signal, true)
      if (!input) return 'defer'
      current = byteRevision(photo)
      bitmap = await rasters.run(pixels * 48, memory, signal, async () => {
        const { width, height } = sizeOf(photo, false)
        const original = makeCanvas(width, height)
        try {
          const rendered = await renderExport(original, photo.edit, signal, { file: input, untouched: false, fitEdge: edge })
          if (!('close' in rendered)) throw Error('无法读取高清区域')
          return rendered
        } finally { original.width = original.height = 0 }
      }, false, true)
    } else {
      const frame = await preparePrecision(photo, edge, signal, { idle: true })
      try {
        if (frame.width !== width || frame.height !== height) return
        bitmap = await frame.display(signal)
      } finally { frame.release() }
    }
    if (bitmap.width !== width || bitmap.height !== height) return
    if (await current(signal) && !signal.aborted && canvas.isConnected) {
      // Commit size and pixels together only after validating this source.
      canvas.width = width
      canvas.height = height
      canvas.getContext('2d')!.drawImage(bitmap, 0, 0)
      surface.publish(canvas, current)
    }
  } finally {
    bitmap?.close()
    stop?.()
  }
}

export function refineFitColor(photo: Photo, canvas: HTMLCanvasElement, surface: FitSurface, gpu?: boolean) {
  // On a warm switch the parent binds the selected bitmap after this
  // layout effect. Check availability in draw, just before admission.
  if (canvas.dataset.colorFit || limitsDetail(desktop) ||
      (!byteCandidate(photo) && precisionRoute(photo) !== 'auto')) return
  const listeners = new AbortController()
  let timer = 0, running: AbortController | undefined
  let recovery: (() => void) | undefined
  const pause = () => {
    recovery?.()
    recovery = undefined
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
      if (!canvas.dataset.colorFit && (!deferred || attempt === 2)) surface.fallback()
      if (!deferred || canvas.dataset.colorFit || attempt === 3) listeners.abort()
      else if (attempt < 2) queue(attempt + 1)
      else {
        // Subscribe to the existing shared pressure samples only after the
        // bounded backoff. Spend one final attempt on actual recovery.
        const pixels = photo.width * photo.height
        recovery = monitor?.((memory, working, background) => {
          if (!recovery || working || background || !fullSize.available() || !hasSource(photo, true) ||
              !fitsColorBudget(memory, pixels) || rasters.spare(memory) < pixels * 48) return
          recovery()
          recovery = undefined
          queue(3)
        })
      }
    }, attempt === 3 ? 0 : delay * 2 ** attempt)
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
