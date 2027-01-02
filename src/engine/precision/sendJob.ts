import type { PreviewJob } from './previewWorker.ts'
import type { Job, Compression, Display } from './worker.ts'
import type { LayerPatch } from './composite.ts'
import type { connectNoise } from './noiseBridge.ts'

type Packet = PreviewJob | Job | Compression | Display | LayerPatch

// One outstanding message per worker. Return the whole reply, even on a
// render error, so the caller can reclaim its sensor or retained model.
export async function sendJob<T>(
  worker: Worker, data: Packet, signal: AbortSignal,
  connect?: (progress: () => void) => ReturnType<typeof connectNoise>,
) {
  signal.throwIfAborted()
  let timer: ReturnType<typeof setTimeout> | undefined
  let noise: ReturnType<typeof connectNoise>
  let receive: Worker['onmessage'], abort: () => void
  return new Promise<T & { error?: string }>((resolve, reject) => {
    const fail = () => reject(Error('无法读取或处理高精度原片'))
    const touch = () => {
      clearTimeout(timer)
      timer = setTimeout(fail, 300_000)
    }
    abort = () => reject(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
    worker.onerror = worker.onmessageerror = fail
    worker.onmessage = receive = event => resolve(event.data)
    noise = connect?.(touch)
    touch()
    const transfer: Transferable[] = 'source' in data ? [data.source.data] : []
    if ('patch' in data) transfer.push(data.patch.data.buffer)
    if (noise) transfer.push(noise.link.port)
    try { worker.postMessage(noise ? { ...data, noise: noise.link } : data, transfer) }
    catch { fail() }
  }).finally(() => {
    noise?.close()
    clearTimeout(timer)
    signal.removeEventListener('abort', abort)
    // A photo switch may already have handed the worker to the history cache.
    if (worker.onmessage === receive) worker.onmessage = worker.onerror = worker.onmessageerror = null
  })
}
