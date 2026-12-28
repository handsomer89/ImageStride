import { rasters } from '../rasterBudget'
import NoiseWorker from './noiseReviewWorker?worker&inline'
import type { ReviewJob } from './noiseReviewWorker'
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
  if (signal.aborted) {
    if (!(source instanceof Blob)) restore?.(source)
    signal.throwIfAborted()
  }
  const worker = new NoiseWorker()
  let serial = 0
  const failure = () => Error('RAW 降噪解码失败，请切换档位后重试。')
  const close = () => {
    if (restore) {
      const timer = window.setTimeout(() => worker.terminate(), 5000)
      worker.onmessage = ({ data }) => {
        if (!data.source) return
        window.clearTimeout(timer)
        restore(data.source)
        worker.terminate()
      }
      worker.postMessage('release')
    } else worker.terminate()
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
  const render = (rect: PixelRect, develop: DevelopSettings, signal: AbortSignal) => {
    signal.throwIfAborted()
    const { rotation, mirror } = photo.edit
    const edit = { ...photo.edit, develop }
    checkNoiseModel(edit, width, height)
    const id = ++serial
    let timer = 0
    let noise: ReturnType<typeof connectNoise>
    let stop: () => void
    return new Promise<ImageData>((resolve, reject) => {
      const fail = () => reject(Error(develop.neural ? 'AI 降噪失败' : '处理失败，请重试。'))
      const touch = () => {
        window.clearTimeout(timer)
        timer = window.setTimeout(fail, 300_000)
      }
      stop = () => reject(signal.reason)
      signal.addEventListener('abort', stop, { once: true })
      noise = connectNoise(edit, hardwareEnabled(), signal, touch)
      touch()
      const task: ReviewJob = { id, rotation, mirror, develop, rect, link: noise?.link }
      worker.onerror = worker.onmessageerror = fail
      worker.onmessage = ({ data }) => {
        if (data.id === id) data.pixels ? resolve(data.pixels) : fail()
      }
      worker.postMessage(task, noise ? [noise.link.port] : [])
    }).finally(() => {
      signal.removeEventListener('abort', stop)
      window.clearTimeout(timer)
      noise?.close()
    })
  }
  const unpin = rasters.retain(width * height * 6)
  return { close: () => { unpin(); close() }, render, measurement }
}

export function reviewSession(photo: Photo) {
  const controller = new AbortController()
  const frames = new Map<number, ReturnType<typeof openFrame>>()
  async function get(v: DevelopSettings, signal: AbortSignal) {
    signal.throwIfAborted()
    const level = photo.raw ? decodeVariant(v) : 0
    const saved = frames.get(level)
    if (saved) return saved
    // FBDD off with the same recovery flag provides the before comparison.
    for (const [key, older] of frames) {
      if (Math.floor(key / 3) === Math.floor(level / 3) && (!v.fbdd || key % 3 === 0)) continue
      frames.delete(key)
      const frame = await older.catch(() => undefined)
      frame?.close()
      signal.throwIfAborted()
    }
    const next = fullSize.run(controller.signal, () =>
      withPrecisionBudget(photo, controller.signal, () =>
        openFrame({ ...photo, edit: { ...photo.edit, develop: v } }, controller.signal), true),
      photo.width * photo.height * 48)
    frames.set(level, next)
    try {
      return await next
    } catch (error) {
      if (frames.get(level) === next) frames.delete(level)
      throw error
    }
  }
  return {
    get,
    close() {
      controller.abort()
      for (const entry of frames.values()) void entry.then(frame => frame.close(), () => {})
      frames.clear()
    },
  }
}
