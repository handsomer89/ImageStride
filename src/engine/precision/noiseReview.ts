import { rasters } from '../rasterBudget'
import { precisionBytes } from '../previewMemory'
import NoiseWorker from './noiseReviewWorker?worker&inline'
import type { ReviewJob } from './noiseReviewWorker'
import type { PrecisionSource } from './surface'
import type { NoiseMeasurement } from '../develop/meter'
import type { DevelopSettings } from '../develop/settings'
import type { Photo } from '../../core/model'
import type { PixelRect } from '../../platform/modelTypes'
import { withPrecisionBudget, openInput } from './input'
import { checkNoiseModel, connectNoise } from './noiseBridge'
import { fullSize } from '../fullSize'
import { hardwareEnabled } from '../pipeline'

// All adjustments share the same source. Return it to the editor on close.
// Only a small, oriented proof crosses the UI thread during pan and zoom.
async function openFrame(photo: Photo, signal: AbortSignal) {
  const { width, height } = photo
  const { source, restore } = await openInput(photo, signal)
  let worker: Worker
  try {
    signal.throwIfAborted()
    worker = new NoiseWorker()
  } catch (error) {
    restore?.(source)
    throw error
  }
  let serial = 0
  const failure = () => Error('无法读取或处理高精度原片')
  const close = () => {
    if (!restore) return worker.terminate()
    // A failed transfer still owns the original here. After transfer, keep
    // the loan until the worker returns it or is definitively terminated.
    const timer = window.setTimeout(() => finish(), 5000)
    const finish = (frame?: PrecisionSource) => {
      window.clearTimeout(timer)
      worker.onmessage = worker.onerror = worker.onmessageerror = null
      worker.terminate()
      restore(frame)
    }
    if (source.data.byteLength) return finish(source)
    worker.onmessage = ({ data }) => { if (data.source) finish(data.source) }
    worker.onerror = worker.onmessageerror = () => finish()
    try { worker.postMessage('release') } catch { finish() }
  }
  let deadline = 0
  let cancel: () => void
  const measurement = await new Promise<NoiseMeasurement>((resolve, reject) => {
    cancel = () => reject(signal.reason)
    signal.addEventListener('abort', cancel, { once: true })
    deadline = window.setTimeout(() => reject(failure()), 300_000)
    worker.onerror = worker.onmessageerror = () => reject(failure())
    worker.onmessage = ({ data }) => data.measurement ? resolve(data.measurement) : reject(failure())
    worker.postMessage({ source, width, height }, [source.data])
  }).catch(error => {
    close()
    throw error
  }).finally(() => {
    signal.removeEventListener('abort', cancel)
    window.clearTimeout(deadline)
  })
  if (signal.aborted) {
    close()
    signal.throwIfAborted()
  }
  const request = (rect: PixelRect, develop: DevelopSettings, signal: AbortSignal, prepared?: number) => {
    signal.throwIfAborted()
    const { rotation, mirror } = photo.edit
    const edit = { ...photo.edit, develop }
    checkNoiseModel(edit, width, height)
    const id = ++serial
    let timer = 0
    let noise: ReturnType<typeof connectNoise>
    let stop: () => void
    return new Promise<{ id: number; pixels?: ImageData }>((resolve, reject) => {
      const fail = () => reject(Error(develop.neural ? 'AI 降噪失败' : '处理失败，请重试。'))
      const touch = () => {
        window.clearTimeout(timer)
        timer = window.setTimeout(fail, 300_000)
      }
      stop = () => reject(signal.reason)
      signal.addEventListener('abort', stop, { once: true })
      if (!prepared) noise = connectNoise(edit, hardwareEnabled(), signal, touch)
      touch()
      const task: ReviewJob = { id, rotation, mirror, develop, rect, prepared, link: noise?.link }
      worker.onerror = worker.onmessageerror = fail
      worker.onmessage = ({ data }) => {
        if (data.id === id) data.error ? fail() : resolve(data)
      }
      if (noise) signal.addEventListener('abort', () => worker.postMessage({ drop: id }), { once: true })
      worker.postMessage(task, noise ? [noise.link.port] : [])
    }).finally(() => {
      signal.removeEventListener('abort', stop)
      window.clearTimeout(timer)
      noise?.close()
    })
  }
  const render = async (rect: PixelRect, develop: DevelopSettings, signal: AbortSignal, prepared?: number) => {
    const { pixels } = await request(rect, develop, signal, prepared)
    if (!pixels) throw failure()
    return pixels
  }
  // Keep the model result as a small, ungraded 16-bit rectangle in this
  // worker. Subsequent renders refer to it by request ID, never a full frame.
  const prepare = async (rect: PixelRect, develop: DevelopSettings, signal: AbortSignal) => {
    const { id } = await request(rect, develop, signal)
    signal.throwIfAborted()
    return (values: DevelopSettings, next: AbortSignal) => render(rect, values, next, id)
  }
  const unpin = rasters.retain(width * height * 6)
  return { close: () => { unpin(); close() }, render, prepare, measurement }
}

export function reviewSession(photo: Photo) {
  const controller = new AbortController()
  const { signal } = controller
  let ready: ReturnType<typeof openFrame> | undefined
  return {
    get() {
      signal.throwIfAborted()
      return ready ??= fullSize.run(signal, () =>
        withPrecisionBudget(photo, signal, () => openFrame(photo, signal), true),
        precisionBytes(photo.width * photo.height),
      ).catch(error => {
        ready = undefined
        throw error
      })
    },
    close() {
      controller.abort()
      void ready?.then(frame => frame.close(), () => {})
      ready = undefined
    },
  }
}
