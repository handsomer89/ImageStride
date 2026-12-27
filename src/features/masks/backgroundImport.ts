import BackgroundWorker from '../../engine/masks/backgroundWorker?worker&inline'
import type { BackgroundImage } from '../../engine/masks/backgroundMaster'
import { checkBackgroundSize } from '../../engine/masks/backgroundFile'
import { desktop } from '../../platform/desktop'

type Prepared = { image: BackgroundImage; png?: Blob; width?: number; height?: number }

async function prepare(file: File, report: (phase: string) => void, signal: AbortSignal) {
  checkBackgroundSize(file.size)
  report('正在检查背景照片')
  const worker = new BackgroundWorker()
  let timer = 0
  let stop: () => void = () => {}
  try {
    return await new Promise<Prepared>((resolve, reject) => {
      stop = () => reject(Error('已取消背景导入'))
      if (signal.aborted) return stop()
      signal.addEventListener('abort', stop, { once: true })
      timer = window.setTimeout(() => reject(Error('背景导入超时，请试用较小的照片')), 120000)
      worker.onmessage = ({ data }) => {
        try {
          if (data.error) reject(Error(data.error))
          else if (data.phase) report(data.phase)
          else if (data.image) resolve(data)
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
      worker.postMessage({ file, preserve: !!desktop })
    })
  } finally {
    window.clearTimeout(timer)
    signal.removeEventListener('abort', stop)
    worker.terminate()
  }
}

export async function importBackground(
  file: File,
  report: (phase: string) => void,
  signal: AbortSignal,
): Promise<BackgroundImage> {
  // Terminate the decoder and release its full-size canvas before the IPC
  // write. Only the compact raster and immutable reference enter edit history.
  const { image, png, width, height } = await prepare(file, report, signal)
  if (signal.aborted) throw Error('已取消背景导入')
  if (!png) return image
  if (!desktop?.storeLayerMaster) throw Error('请更新桌面版后再导入原尺寸背景照片')
  report('正在保存原尺寸背景照片')
  const bytes = new Uint8Array(await png.arrayBuffer())
  if (signal.aborted) throw Error('已取消背景导入')
  const master = await desktop.storeLayerMaster(bytes)
  if (signal.aborted) throw Error('已取消背景导入')
  if (master.width !== width || master.height !== height)
    throw Error('原尺寸背景照片保存后尺寸不符，请重新导入')
  return { ...image, master }
}
