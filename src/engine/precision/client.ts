import { rasters } from '../rasterBudget'
import { precisionBytes } from '../previewMemory'
import { reportOutputError, reportPrecision } from './diagnostics'
import { paintLayers } from './overlay'
import type { LayerPatch } from './composite'
import { loadBackgroundMaster } from '../masks/backgroundMaster'
import { desktop } from '../../platform/desktop'
import { preferredAdapter } from '../../platform/models'
import { denoiseKey } from '../develop/settings'
import { fitsDetailNoise } from './detailNoise'
import { checkNoiseModel, connectNoise } from './noiseBridge'
import PrecisionWorker from './worker?worker&inline'
import type { Job, Compression, Display } from './worker'
import type { Photo } from '../../core/model'
import { nativeWindow, windowGrade, type Region } from '../nativeWindow'
import type { PrecisionBackend } from './pipeline'
import { checkDimensions, type PrecisionSource } from './surface'
import { unsupportedEdit } from './cpu'
import { fullSize } from '../fullSize'
import { hardwareEnabled } from '../pipeline'
import { tr } from '../../i18n/index'
import { presentationBytes, tileBytes } from './gpuBudget'
import { withPrecisionBudget, openInput, outputGpu, WindowInput } from './input'
import { effectLabels, usesByteAssets } from './policy'

export type PrecisionFrame = {
  width: number
  height: number
  backend: PrecisionBackend
  encode: (format: Compression['format'], quality: number, signal: AbortSignal) => Promise<Blob>
  display: (signal: AbortSignal, edge: number) => Promise<ImageBitmap>
  release: () => void
}

// Cancellation is immediate for the caller. Give a worker holding the only
// sensor a short chance to return it, without retaining its rendered output.
function reclaim(worker: Worker, restore: (frame?: PrecisionSource) => void) {
  return new Promise<void>(resolve => {
    const timer = window.setTimeout(() => finish(), 3000)
    function finish(frame?: PrecisionSource) {
      window.clearTimeout(timer)
      worker.onmessage = worker.onerror = worker.onmessageerror = null
      worker.terminate()
      try { restore(frame) } finally { resolve() }
    }
    worker.onmessage = ({ data }) => finish(data.original)
    worker.onerror = worker.onmessageerror = () => finish()
  })
}

// One serial region reader per selected source and geometry.
export class PrecisionReader {
  readonly pixels = new WindowInput()
  private thread?: Worker
  get worker() {
    return this.thread ??= new PrecisionWorker()
  }
  close() {
    this.pixels.clear()
    this.thread?.terminate()
    this.thread = undefined
  }
}

export function preparePrecision(
  photo: Photo, maxEdge: number, signal: AbortSignal,
  { area, refill, output, reader }: {
    reader?: PrecisionReader
    area?: Region; refill?: boolean; output?: boolean
  } = {},
): Promise<PrecisionFrame> {
  const run = (cancel: (reason: unknown) => void) => fullSize.run<PrecisionFrame>(signal, async () => {
    const { width, height } = photo
    if (area && (!fullSize.automatic(signal) || !windowGrade(photo))) throw Error('当前资源不足')
    // Output size overrides per-photo enlargement. Active enlargement is
    // rejected in the output encoder before this point.
    const patch = area && nativeWindow(photo, area)
    const edit = patch ? { ...photo.edit, crop: patch.crop } : photo.edit.detail ? { ...photo.edit, detail: undefined } : photo.edit
    checkDimensions(width, height)
    checkNoiseModel(edit, width, height)
    if (photo.sample !== undefined) throw Error('内置样片请使用普通导出')
    const blocked = unsupportedEdit(edit)
    if (blocked) {
      const label = effectLabels[blocked]
      throw Error(label
        ? tr('「{0}」需要普通导出，请关闭高精度处理以保留全部效果', tr(label))
        : tr('部分效果需要普通导出，请关闭高精度处理以保留全部效果'))
    }
    return withPrecisionBudget(photo, signal, async ({ cache, memory }) => {
      const background = await loadBackgroundMaster(edit.background, desktop?.loadLayerMaster)
      const automatic = fullSize.automatic(signal)
      const adapter = automatic && !maxEdge && !area && edit.develop?.neural &&
        cache && fitsDetailNoise(memory, width * height * 6) ? preferredAdapter() : undefined
      const pass = adapter && denoiseKey(edit, hardwareEnabled(), adapter)
      const input = await openInput(photo, signal, {
        area: patch?.input, region: cache ? reader?.pixels : undefined, refill: automatic && cache && refill, noiseKey: pass, output,
      })
      const { source, denoised, saveNoise } = input
      let { restore } = input
      const matches = () => pass === denoiseKey(edit, hardwareEnabled(), preferredAdapter())
      let worker: Worker
      try {
        signal.throwIfAborted()
        if (pass && !matches()) throw Error('当前资源不足')
        worker = reader?.worker ?? new PrecisionWorker()
      } catch (error) {
        restore?.(source)
        throw error
      }
      const release = () => { if (!reader) worker.terminate() }
      function send<T>(data: Job | LayerPatch | Compression | Display, signal: AbortSignal): Promise<T> {
        let teardown: () => void = () => {}
        return new Promise<T>((resolve, reject) => {
          signal.throwIfAborted()
          const abort = () => reject(signal.reason)
          const fail = () => reject(Error('高精度处理失败，请检查原片或使用普通导出'))
          let timeout = 0
          const touch = () => {
            window.clearTimeout(timeout)
            timeout = window.setTimeout(fail, 300_000)
          }
          const noise = 'source' in data && connectNoise(data.edit, data.hardware, signal, touch, adapter)
          touch()
          signal.addEventListener('abort', abort, { once: true })
          worker.onerror = fail
          worker.onmessageerror = fail
          worker.onmessage = ({ data }) => {
            restore?.(data.original)
            restore = undefined
            if (saveNoise && data.denoised && !data.error && matches()) saveNoise(data.denoised)
            if (data.error) reject(Error(data.error))
            else resolve(data.result)
          }
          teardown = () => {
            if (noise) noise.close()
            signal.removeEventListener('abort', abort)
            window.clearTimeout(timeout)
            worker.onmessage = worker.onerror = worker.onmessageerror = null
          }
          try {
            const transfer: Transferable[] = 'source' in data ? [data.source.data] : []
            if ('patch' in data) transfer.push(data.patch.data.buffer)
            if (noise) transfer.push(noise.link.port)
            worker.postMessage(noise ? { ...data, noise: noise.link } : data, transfer)
          } catch {
            fail()
          }
        }).finally(() => teardown())
      }
      const hardware = hardwareEnabled()
      const w = patch?.input.w ?? width
      const h = patch?.input.h ?? height
      // Only window reads with no downstream composition can go straight to
      // the display. Charge the presentation buffers to the same GPU lease.
      const screen = reader && area && !maxEdge ? presentationBytes(area.w, area.h) : 0
      const bytes = tileBytes(w, h)
      const grant = hardware && outputGpu(memory, bytes, () => worker.postMessage({ revoke: 'memory' }), screen)
      const lease = typeof grant === 'object' ? grant : undefined
      const present = !!screen && !!lease && lease.bytes > bytes
      try {
        // A hit supplies the network's exact linear output. Keep every
        // subsequent filter, grade, geometry and layer in its original order.
        const develop = denoised && edit.develop ? { ...edit.develop, neural: 0 } : edit.develop
        const info = await send<Pick<PrecisionFrame, 'width' | 'height' | 'backend'>>(
          { source, domain: patch?.domain, edit: { ...edit, develop, layers: undefined }, background, width: w, height: h, saveNoise: !!saveNoise,
            maxEdge, returnInput: !!restore, hardware, present, probe: lease?.probe, blocked: typeof grant === 'string' ? grant : undefined }, signal,
        )
        lease?.result(info.backend)
        if (usesByteAssets(edit)) info.backend.byteAssets = true
        await paintLayers(edit, info.width, info.height, signal, patch => send<void>(patch, signal))
        const unpin = rasters.retain(info.width * info.height * 6)
        return {
          ...info, release: () => { release(); unpin() },
          display: (nextSignal, edge) => send<ImageBitmap>({ display: true, edge, discard: !!reader }, nextSignal),
          encode: (format, quality, nextSignal) => send<Blob>({ format, quality }, nextSignal),
        }
      } catch (error) {
        if (!reader && restore && !source.data.byteLength && signal.aborted) {
          // Notify the caller now, but keep both reservations until the worker exits.
          cancel(error)
          if (lease) worker.postMessage({ revoke: 'cancel' })
          await reclaim(worker, restore)
        } else {
          release()
          restore?.(source.data.byteLength ? source : undefined)
        }
        throw error
      } finally {
        lease?.release()
      }
    })
  }, precisionBytes(photo.width * photo.height))
  return new Promise<PrecisionFrame>((resolve, reject) => { run(reject).then(resolve, reject) })
}

// Every automatic view releases RGB16 storage as soon as its bitmap is ready.
export async function precisionDisplay(photo: Photo, signal: AbortSignal,
  { edge = 0, area, reader, refill }: { edge?: number; area?: Region; reader?: PrecisionReader; refill?: boolean } = {}) {
  let frame: PrecisionFrame | undefined
  try {
    frame = await preparePrecision(photo, 0, signal, { area, reader, refill })
    return await frame.display(signal, edge)
  } catch (error) {
    // Never let a cancelled worker reply to a later view.
    reader?.close()
    throw error
  } finally { frame?.release() }
}

// Only the output encoder takes this path. The same underlying renderer is
// reused for moving inspection windows, which must never generate log traffic.
export async function prepareOutput(...args: Parameters<typeof preparePrecision>): Promise<PrecisionFrame> {
  const [photo, maxEdge, signal, options] = args
  const started = performance.now()
  try {
    const frame = await preparePrecision(photo, maxEdge, signal, { ...options, output: true })
    reportPrecision(photo, frame.backend, performance.now() - started)
    return frame
  } catch (error) {
    if (!signal.aborted) reportOutputError(photo, error)
    throw error
  }
}
