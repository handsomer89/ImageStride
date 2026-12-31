import { useLayoutEffect, useMemo, useRef } from 'react'
import { monitor } from '../../app/previewMonitor'
import { sizeOf, type Photo } from '../../core/model'
import { revisionOf } from '../../engine/precision/input'
import { automaticPixels } from '../../engine/precision/previewInput'
import { rasters } from '../../engine/rasterBudget'
import { desktop } from '../../platform/desktop'
import type { OutputRaster, OutputRequest } from '../export/encodeOutput'
import { fitsColorBudget, limitsDetail } from './previewQuality'
import OutputFitWorker from './outputFitWorker?worker&inline'

async function reduceBytes(canvas: HTMLCanvasElement, edge: number, signal: AbortSignal) {
  const bitmap = await createImageBitmap(canvas)
  let worker: Worker | undefined
  try {
    signal.throwIfAborted()
    const task = worker = new OutputFitWorker()
    return await new Promise<ImageBitmap>((resolve, reject) => {
      task.onmessage = e => resolve(e.data)
      task.onmessageerror = task.onerror = () => reject()
      signal.addEventListener('abort', () => reject(), { once: true })
      task.postMessage({ bitmap, edge }, [bitmap])
    })
  } finally {
    bitmap.close()
    worker?.terminate()
  }
}

// Export temporarily disables the inspector. Bind to the committed display
// instead, never the interactive canvas, a history entry or an inspection tile.
export function useOutputFit(photo: Photo | undefined, reload: number, report: (image?: HTMLCanvasElement) => void) {
  const source = desktop && photo && !photo.raw && !photo.transparent && photo.sample === undefined &&
    /\.png$/i.test(photo.sourceName ?? photo.name) && photo.width * photo.height <= automaticPixels ? photo : undefined
  const revision = useRef<string | undefined>(undefined)
  useLayoutEffect(() => {
    if (!source) return
    const controller = new AbortController()
    void revisionOf(source, controller.signal).then(value => {
      if (!controller.signal.aborted) revision.current = value
    }).catch(() => {})
    return () => { controller.abort(); revision.current = undefined }
  }, [source?.id, reload])
  return useMemo(() => source && createTarget(source, revision, report),
    [source?.id, source?.width, source?.height, source?.precisionSource, source?.edit, reload, report])
}
export type OutputFit = NonNullable<ReturnType<typeof useOutputFit>>

function createTarget(photo: Photo, revision: { current?: string }, report: (image?: HTMLCanvasElement) => void) {
  let canvas: HTMLCanvasElement | undefined
  let pending: AbortController | undefined
  return {
    bind(target: HTMLCanvasElement) {
      canvas = target
      return () => {
        pending?.abort()
        if (target.dataset.colorFit) report()
        canvas = undefined
      }
    },
    begin(request: OutputRequest, parent: AbortSignal) {
      const target = canvas, stamp = revision.current
      if (!target || target.dataset.colorFit || !stamp || !desktop || limitsDetail(desktop) ||
          request.photo.id !== photo.id || request.photo.edit !== photo.edit || request.look || request.detail ||
          request.format !== 'image/png' || request.maxEdge || parent.aborted) return
      const { width, height } = sizeOf(photo)
      const edge = Math.max(target.width, target.height)
      const factor = edge / Math.max(width, height)
      if (!(factor > 0 && factor < 1) || Math.round(width * factor) !== target.width ||
          Math.round(height * factor) !== target.height) return

      pending?.abort()
      const job = pending = new AbortController()
      const signal = AbortSignal.any([job.signal, parent])
      const pixels = width * height
      let result: ImageBitmap | undefined
      let unpin: (() => void) | undefined
      let stop: (() => void) | undefined
      let reading: Promise<void> | undefined
      const reduce = async (raster: OutputRaster) => {
        if (!desktop || signal.aborted || raster.width !== width || raster.height !== height ||
            ('encode' in raster) !== (photo.precisionSource === 'png16')) return
        const memory = await desktop.previewMemory()
        // Byte exports temporarily need a bitmap and packed sRGB working
        // copy. RGB16 is already packed in the existing output worker.
        const bytes = target.width * target.height * 16 + ('encode' in raster ? 0 : pixels * 12) + 16 * 1024 ** 2
        if (signal.aborted || !fitsColorBudget(memory, pixels) || rasters.spare(memory) < bytes) return
        unpin = rasters.retain(bytes)
        stop = monitor?.((sample, working, background) => {
          // A new monitor reports pressure before its first IPC sample.
          // Only that synchronous notification may use the just-read value.
          if (background || working || !fitsColorBudget(stop ? sample : sample ?? memory, pixels)) job.abort()
        })
        signal.throwIfAborted()
        const frame = 'encode' in raster ? await raster.display?.(signal, edge) : await reduceBytes(raster, edge, signal)
        if (signal.aborted) frame?.close()
        else if (frame) {
          result = frame
          unpin()
          unpin = rasters.retain(frame.width * frame.height * 4)
        }
      }
      const publish = async () => {
        if (!result || signal.aborted || result.width !== target.width || result.height !== target.height) return
        const current = await revisionOf(photo, AbortSignal.any([signal, AbortSignal.timeout(1500)])).catch(() => '')
        if (current !== stamp || signal.aborted || canvas !== target || !target.isConnected) return
        target.getContext('2d')!.drawImage(result, 0, 0)
        target.dataset.colorFit = 'true'
        report(target)
      }
      return {
        inspect(raster: OutputRaster) {
          if (signal.aborted) return Promise.resolve()
          // Also bound a stalled IPC sample or bitmap snapshot. Interrupting
          // the reader lets the encoder dispose of its full raster immediately.
          const interrupted = new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }))
          void interrupted.then(() => { stop?.(); result?.close(); unpin?.() })
          const timer = window.setTimeout(() => job.abort(), 15000)
          return reading = Promise.race([reduce(raster), interrupted]).catch(() => {})
            .finally(() => window.clearTimeout(timer))
        },
        async complete(written: boolean) {
          if (!written) job.abort()
          try {
            await reading
            if (written && !signal.aborted) await publish()
          } finally {
            job.abort()
            if (pending === job) pending = undefined
          }
        },
      }
    },
  }
}
