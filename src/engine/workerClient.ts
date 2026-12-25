import WorkerClass from './exportWorker?worker&inline'
import type { Edit } from '../core/model'
import { hardwareEnabled, renderPixels } from './pipeline'

let worker: Worker | undefined
let coolDown = 0
export const exportStats = { gpu: 0, total: 0 }

// The export queue consumes one image at a time. Transfer the backing buffers,
// not copies. The source canvas remains available for retry on worker failure.
export async function renderExport(canvas: HTMLCanvasElement, edit: Edit): Promise<ImageData> {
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
    coolDown = window.setTimeout(() => {
      worker?.terminate()
      worker = undefined
    }, 30000)
  }
}
