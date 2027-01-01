import { rasters } from '../rasterBudget'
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
import type { Job, Compression } from './worker'
import type { Crop, Photo } from '../../core/model'
import { nativeWindow, windowGrade } from '../nativeWindow'
import type { PrecisionBackend } from './pipeline'
import { checkDimensions, type PrecisionSource } from './surface'
import { unsupportedEdit } from './cpu'
import { fullSize } from '../fullSize'
import { hardwareEnabled } from '../pipeline'
import { tr } from '../../i18n/index'
import { tileBytes } from './gpuBudget'
import { withPrecisionBudget, hasResident, openInput, outputGpu, type originalLoan } from './input'
import { effectLabels, usesByteAssets } from './policy'

export type PrecisionFrame = {
  width: number
  height: number
  backend: PrecisionBackend
  encode: (format: Compression['format'], quality: number, signal: AbortSignal) => Promise<Blob>
  display: (signal: AbortSignal) => Promise<ImageBitmap>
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

export function preparePrecision(
  photo: Photo, maxEdge: number, signal: AbortSignal,
  { original, area, idle, output, reader }: {
    reader?: Worker
    original?: ReturnType<typeof originalLoan>; area?: Crop; idle?: boolean; output?: boolean
  } = {},
): Promise<PrecisionFrame> {
  const run = (cancel: (reason: unknown) => void) => fullSize.run<PrecisionFrame>(signal, async () => {
    const { width, height } = photo
    if (area && (!fullSize.automatic(signal) || !windowGrade(photo) ||
        (!photo.raw && (photo.precisionSource !== 'png16' || !hasResident(photo))))) throw Error('当前资源不足')
    // Output size overrides per-photo enlargement. Active enlargement is
    // rejected in the output encoder before this point.
    const patch = area && nativeWindow(photo, area)
    const edit = patch ? { ...photo.edit, crop: patch.crop } : photo.edit.detail ? { ...photo.edit, detail: undefined } : photo.edit
    checkDimensions(width, height)
    checkNoiseModel(edit, width, height)
    if (photo.sample !== undefined || photo.transparent)
      throw Error('需要无透明通道、非交错的 16 位 sRGB PNG 或相机 RAW')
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
      const adapter = automatic && !maxEdge && !area && photo.raw && edit.develop?.neural &&
        cache && fitsDetailNoise(memory, width * height * 6) ? preferredAdapter() : undefined
      const pass = adapter && denoiseKey(edit, hardwareEnabled(), adapter)
      const input = await (original ? original.read(photo, signal, cache) :
        openInput(photo, signal, { area: patch?.input, refill: automatic && cache && !idle, noiseKey: pass, output }))
      const { source, denoised, saveNoise } = input
      let { restore } = input
      const matches = () => pass === denoiseKey(edit, hardwareEnabled(), preferredAdapter())
      let worker: Worker
      try {
        signal.throwIfAborted()
        if (pass && !matches()) throw Error('当前资源不足')
        worker = patch && reader ? reader : new PrecisionWorker()
      } catch (error) {
        if (!(source instanceof Blob)) restore?.(source)
        throw error
      }
      const release = () => { if (worker !== reader) worker.terminate() }
      function send<T>(data: Job | LayerPatch | Compression | { display: true; discard?: boolean }, signal: AbortSignal): Promise<T> {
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
            const transfer: Transferable[] = 'source' in data && !(data.source instanceof Blob) ? [data.source.data] : []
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
      const grant = hardware ? outputGpu(memory, tileBytes(w, h),
        () => worker.postMessage({ revoke: 'memory' })) : undefined
      const lease = typeof grant === 'object' ? grant : undefined
      try {
        // A hit supplies the network's exact linear output. Keep every
        // subsequent filter, grade, geometry and layer in its original order.
        const develop = denoised && edit.develop ? { ...edit.develop, neural: 0 } : edit.develop
        const info = await send<Pick<PrecisionFrame, 'width' | 'height' | 'backend'>>(
          { source, domain: patch?.domain, edit: { ...edit, develop, layers: undefined }, background, width: w, height: h, saveNoise: !!saveNoise,
            maxEdge, returnInput: !!restore, hardware, probe: lease?.probe, blocked: typeof grant === 'string' ? grant : undefined }, signal,
        )
        lease?.result(info.backend)
        lease?.release()
        if (usesByteAssets(edit)) info.backend.byteAssets = true
        await paintLayers(edit, info.width, info.height, signal, patch => send<void>(patch, signal))
        const unpin = rasters.retain(info.width * info.height * 6)
        return {
          ...info, release: () => { release(); unpin() },
          display: (nextSignal) => send<ImageBitmap>({ display: true, discard: !!reader }, nextSignal),
          encode: (format, quality, nextSignal) => send<Blob>({ format, quality }, nextSignal),
        }
      } catch (error) {
        if (restore && !(source instanceof Blob) && !source.data.byteLength && signal.aborted) {
          // Notify the caller now, but keep both reservations until the worker exits.
          cancel(error)
          if (lease) worker.postMessage({ revoke: 'cancel' })
          await reclaim(worker, restore)
        } else {
          release()
          restore?.(!(source instanceof Blob) && source.data.byteLength ? source : undefined)
        }
        throw error
      } finally {
        lease?.release()
      }
    })
  }, photo.width * photo.height * 48)
  return new Promise<PrecisionFrame>((resolve, reject) => { run(reject).then(resolve, reject) })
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
