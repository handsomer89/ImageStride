import BackgroundWorker from '../../engine/masks/backgroundWorker?worker&inline'
import type { Raster } from '../../engine/masks/raster'
import { checkBackgroundSize } from '../../engine/masks/backgroundFile'

export async function importBackground(file: File, report: (phase: string) => void, signal: AbortSignal) {
  checkBackgroundSize(file.size)
  report('正在检查背景照片')
  const worker = new BackgroundWorker()
  let timer = 0
  let stop: () => void = () => {}
  try {
    return await new Promise<Raster>((resolve, reject) => {
      stop = () => reject(Error('已取消背景导入'))
      if (signal.aborted) return stop()
      signal.addEventListener('abort', stop, { once: true })
      timer = window.setTimeout(() => reject(Error('背景导入超时，请试用较小的照片')), 40000)
      worker.onmessage = ({ data }) => {
        try {
          if (data.error) reject(Error(data.error))
          else if (data.phase) report(data.phase)
          else if (data.image) resolve(data.image)
          else reject(Error('无效的背景图片数据'))
        } catch (error) {
          reject(error)
        }
      }
      worker.onerror = (e) => {
        e.preventDefault()
        reject(Error('无法处理背景照片'))
      }
      worker.onmessageerror = () => reject(Error('读取背景照片失败'))
      worker.postMessage(file)
    })
  } finally {
    window.clearTimeout(timer)
    signal.removeEventListener('abort', stop)
    worker.terminate()
  }
}
