import WorkerClass from './exportWorker?worker&inline'
import type { Edit } from '../core/model'
import { hardwareEnabled, renderPixels } from './pipeline'

let worker: Worker | undefined
let coolDown = 0
let available = Promise.resolve()
export const exportStats = { gpu: 0, total: 0 }

// Background exports, detail previews and generation share one renderer. Never
// replace a live response handler or read a second full raster while it is busy.
export function renderExport(canvas: HTMLCanvasElement, edit: Edit): Promise<ImageData> {
  const result = available.then(() => renderOne(canvas, edit))
  // Leave neither a failed promise nor the last full image attached to the tail.
  available = result.then(
    () => undefined,
    () => undefined,
  )
  return result
}

async function renderOne(canvas: HTMLCanvasElement, edit: Edit): Promise<ImageData> {
  const pixels = () => canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height)
  window.clearTimeout(coolDown)
  try {
    const target = (worker ??= new WorkerClass())
    const input = pixels()
    const result = await new Promise<ImageData>((resolve, reject) => {
      target.onerror = (e) => {
        e.preventDefault()
        reject(new Error(e.message))
      }
      target.onmessageerror = () => reject(new Error('导出进程通信中断'))
      target.onmessage = ({ data }) => {
        if (data.error) return reject(new Error(data.error))
        if (data.accelerated) exportStats.gpu++
        resolve(data.image)
      }
      target.postMessage({ input, edit, hardware: hardwareEnabled() }, [input.data.buffer])
    })
    return result
  } catch {
    worker?.terminate()
    worker = undefined
    return renderPixels(pixels(), edit)
  } finally {
    exportStats.total++
    if (worker) {
      worker.onmessage = null
      worker.onerror = null
      worker.onmessageerror = null
      coolDown = window.setTimeout(() => {
        worker?.terminate()
        worker = undefined
      }, 30000)
    }
  }
}
