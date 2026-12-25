import VisionWorker from './visionWorker?worker&inline'
import type { Landmarks } from './types'

export type Analysis = { points: Landmarks; engine: 'GPU' | 'CPU' | '已保存' }
const cache = new WeakMap<HTMLCanvasElement, { gpu: boolean; result: Promise<Analysis> }>()
let worker: Worker | undefined
let workerGPU = false
let cooldown = 0
let queue: Promise<unknown> = Promise.resolve()

function release() {
  worker?.terminate()
  worker = undefined
}
async function run(canvas: HTMLCanvasElement, gpu: boolean): Promise<Analysis> {
  window.clearTimeout(cooldown)
  if (workerGPU !== gpu) release()
  workerGPU = gpu
  const runner = (worker ??= new VisionWorker())
  const k = Math.min(1, 1280 / Math.max(canvas.width, canvas.height))
  const image = await createImageBitmap(canvas, {
    resizeWidth: Math.max(1, Math.round(canvas.width * k)),
    resizeHeight: Math.max(1, Math.round(canvas.height * k)),
    resizeQuality: 'high',
  })
  const delegate = gpu ? 'GPU' : 'CPU'
  let timeout = 0
  try {
    const points = await new Promise<Landmarks>((resolve, reject) => {
      timeout = window.setTimeout(() => reject(Error('识别超时')), 30000)
      runner.onerror = (e) => {
        e.preventDefault()
        reject(Error(e.message))
      }
      runner.onmessageerror = () => reject(Error('识别进程通信中断'))
      runner.onmessage = ({ data }) => (data.error ? reject(Error(data.error)) : resolve(data))
      runner.postMessage({ image, delegate }, [image])
    })
    return { points, engine: delegate }
  } finally {
    window.clearTimeout(timeout)
    cooldown = window.setTimeout(release, 60000)
  }
}

// One outstanding request across preview and batch, bounded by a single pair of models.
export function analyze(canvas: HTMLCanvasElement, gpu: boolean): Promise<Analysis> {
  const prior = cache.get(canvas)
  if (prior?.gpu === gpu) return prior.result
  const result = queue.then(async () => {
    if (gpu) {
      try {
        return await run(canvas, true)
      } catch (error) {
        release()
        console.warn('GPU 人像识别失败，改用 CPU', error)
      }
    }
    return run(canvas, false)
  })
  queue = result.catch(() => {
    cache.delete(canvas)
    release()
  })
  cache.set(canvas, { gpu, result })
  return result
}
