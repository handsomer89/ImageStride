import { rasters } from '../rasterBudget'
import NoiseWorker from './noiseReviewWorker?worker&inline'
import type { ReviewJob } from './noiseReviewWorker'
import type { PrecisionSource } from './surface'
import type { NoiseMeasurement } from '../develop/meter'
import { decodeVariant, type DevelopSettings } from '../develop/settings'
import type { Photo } from '../../core/model'
import type { PixelRect } from '../../platform/modelTypes'
import { withPrecisionBudget, openInput } from './input'
import { checkNoiseModel, connectNoise } from './noiseBridge'
import { fullSize } from '../fullSize'
import { hardwareEnabled } from '../pipeline'

// The modal retains an unfiltered camera decode and at most one alternate
// FBDD variant. The shared sensor buffer goes back to the editor on close.
// Only a small, oriented proof crosses the UI thread during pan and zoom.
async function openFrame(photo: Photo, signal: AbortSignal) {
  const { width, height } = photo
  const { source, restore } = await openInput(photo, signal)
  let worker: Worker
  try {
    signal.throwIfAborted()
    worker = new NoiseWorker()
  } catch (error) {
    if (!(source instanceof Blob)) restore?.(source)
    throw error
  }
  let serial = 0
  const failure = () => Error('RAW 降噪解码失败，请切换档位后重试。')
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
    if (!(source instanceof Blob) && source.data.byteLength) return finish(source)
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
    worker.postMessage({ source, width, height }, source instanceof Blob ? [] : [source.data])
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
  const frames = new Map<number, { ready: ReturnType<typeof openFrame>; controller: AbortController }>()
  let cache = true
  async function release(level: number) {
    const entry = frames.get(level)
    if (!entry) return
    frames.delete(level)
    entry.controller.abort()
    const frame = await entry.ready.catch(() => undefined)
    frame?.close()
  }
  async function get(v: DevelopSettings, signal: AbortSignal, active?: DevelopSettings) {
    signal.throwIfAborted()
    const level = photo.raw ? decodeVariant(v) : 0
    const saved = frames.get(level)
    if (saved) return saved.ready
    // Keep the active worker (and its prepared AI result) while switching
    // the spare slot between a matched baseline and the untouched original.
    const keep = active && decodeVariant(active)
    for (const key of frames.keys()) {
      if (keep !== undefined ? key === keep :
        Math.floor(key / 3) === Math.floor(level / 3) && (!v.fbdd || key % 3 === 0)) continue
      await release(key)
      signal.throwIfAborted()
    }
    const controller = new AbortController()
    const ready = fullSize.run(controller.signal, () =>
      withPrecisionBudget(photo, controller.signal, budget => {
        cache = budget.cache
        return openFrame({ ...photo, edit: { ...photo.edit, develop: v } }, controller.signal)
      }, true), photo.width * photo.height * 48)
    const entry = { ready, controller }
    frames.set(level, entry)
    try {
      return await ready
    } catch (error) {
      if (frames.get(level) === entry) frames.delete(level)
      throw error
    }
  }
  return {
    get,
    // Once the visible pixels are complete, spare full RAW variants are
    // optional. The active variant still owns the prepared AI rectangle.
    settled(v: DevelopSettings) {
      if (!cache) for (const key of frames.keys()) {
        if (key !== decodeVariant(v)) void release(key)
      }
    },
    close() {
      for (const key of frames.keys()) void release(key)
    },
  }
}
