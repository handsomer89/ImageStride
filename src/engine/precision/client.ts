import PrecisionWorker from './worker?worker&inline'
import type { Job, Compression } from './worker'
import type { Photo } from '../../core/model'
import type { PrecisionBackend } from './pipeline'
import { checkDimensions } from './surface'
import { unsupportedEdit } from './cpu'
import { fullSize } from '../fullSize'
import { hardwareEnabled } from '../pipeline'
import { tr } from '../../i18n/index'
import { budgetFor, openInput } from './input'
import { effectLabels } from './policy'

export type PrecisionFrame = {
  width: number
  height: number
  backend: PrecisionBackend
  encode: (format: Compression['format'], quality: number, signal: AbortSignal) => Promise<Blob>
  display: (signal: AbortSignal) => Promise<ImageBitmap>
  release: () => void
}

export function preparePrecision(photo: Photo, maxEdge: number, signal: AbortSignal): Promise<PrecisionFrame> {
  return fullSize.run(signal, async () => {
    const { width, height } = photo
    // Output size overrides per-photo enlargement. Active enlargement is
    // rejected in the output encoder before this point.
    const edit = photo.edit.detail ? { ...photo.edit, detail: undefined } : photo.edit
    checkDimensions(width, height)
    if (photo.sample !== undefined || photo.transparent)
      throw Error('需要无透明通道、非交错的 16 位 sRGB PNG 或相机 RAW')
    const blocked = unsupportedEdit(edit)
    if (blocked) {
      const label = effectLabels[blocked]
      throw Error(label
        ? tr('「{0}」需要普通导出，请关闭高精度处理以保留全部效果', tr(label))
        : tr('部分效果需要普通导出，请关闭高精度处理以保留全部效果'))
    }
    if (!(await budgetFor(photo)).allowed) throw Error('可用内存不足')
    const { source, restore } = await openInput(photo, signal)
    signal.throwIfAborted()
    const worker = new PrecisionWorker()
    const release = () => worker.terminate()
    function send<T>(data: Job | Compression | { display: true }, signal: AbortSignal): Promise<T> {
      let teardown: () => void = () => {}
      return new Promise<T>((resolve, reject) => {
        signal.throwIfAborted()
        const abort = () => reject(signal.reason)
        const fail = () => reject(Error('高精度处理失败，请检查原片或使用普通导出'))
        const timeout = window.setTimeout(fail, 300_000)
        signal.addEventListener('abort', abort, { once: true })
        worker.onerror = fail
        worker.onmessageerror = fail
        worker.onmessage = ({ data }) => {
          if (data.original) restore?.(data.original)
          if (data.error) reject(Error(data.error))
          else resolve(data.result)
        }
        teardown = () => {
          signal.removeEventListener('abort', abort)
          window.clearTimeout(timeout)
          worker.onmessage = worker.onerror = worker.onmessageerror = null
        }
        try {
          worker.postMessage(data, 'source' in data && !(data.source instanceof Blob) ? [data.source.data] : [])
        } catch {
          fail()
        }
      }).finally(() => teardown())
    }
    try {
      const info = await send<Pick<PrecisionFrame, 'width' | 'height' | 'backend'>>(
        { source, edit, width, height, maxEdge, returnInput: !!restore, hardware: hardwareEnabled() }, signal,
      )
      return {
        ...info, release,
        display: (nextSignal) => send<ImageBitmap>({ display: true }, nextSignal),
        encode: (format, quality, nextSignal) => send<Blob>({ format, quality }, nextSignal),
      }
    } catch (error) {
      release()
      throw error
    }
  })
}
