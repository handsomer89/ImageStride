import PrecisionWorker from './worker?worker&inline'
import type { Job, Compression } from './worker'
import type { Photo } from '../../core/model'
import type { PrecisionBackend } from './pipeline'
import { checkDimensions, type RawLinearFrame } from './surface'
import { unsupportedEdit } from './cpu'
import { fullSize } from '../fullSize'
import { hardwareEnabled } from '../pipeline'
import { tr } from '../../i18n/index'
import { loadFile } from '../../platform/storage'

const effectLabels: Record<string, string> = {
  neural: 'AI 降噪', develop: '调色细节', profile: 'RAW 影调', skin: '人像精修', portrait: '人像精修',
  repair: '祛瑕', complexion: '肤色', lut: '滤镜', retouch: '智能选区', garment: '衣物',
  background: '背景', lighting: '光影', lens: '景深', guard: '液化保护', healing: '污点修复',
  finish: '后调色', detail: '超清放大', layers: '图层',
}

export type PrecisionFrame = {
  width: number
  height: number
  backend: PrecisionBackend
  encode: (format: Compression['format'], quality: number, signal: AbortSignal) => Promise<Blob>
  release: () => void
}

async function rawSource(photo: Photo, signal: AbortSignal): Promise<RawLinearFrame> {
  const { fbdd = 0, recover = false } = photo.edit.develop ?? {}
  const response = await fetch('/linear/' + encodeURIComponent(photo.id) +
    '?fbdd=' + fbdd + (recover ? '&recover=1' : ''), { signal })
  if (!response.ok) throw Error('无法读取 16 位 RAW，请检查原片或使用普通导出')
  const info = JSON.parse(response.headers.get('X-ImageStride-Frame') ?? 'null')
  if (info?.width !== photo.width || info.height !== photo.height ||
    info.variant?.fbdd !== fbdd || info.variant.recover !== recover)
    throw Error('RAW 线性数据与请求不符')
  return { ...info, data: await response.arrayBuffer() }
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
    const source = photo.raw ? await rawSource(photo, signal) : await loadFile(photo.id, 0, false, signal)
    signal.throwIfAborted()
    const worker = new PrecisionWorker()
    const release = () => worker.terminate()
    function send<T>(data: Job | Compression, signal: AbortSignal): Promise<T> {
      let teardown: () => void = () => {}
      return new Promise<T>((resolve, reject) => {
        signal.throwIfAborted()
        const abort = () => reject(signal.reason)
        const fail = () => reject(Error('高精度处理失败，请检查原片或使用普通导出'))
        const timeout = window.setTimeout(fail, 300_000)
        signal.addEventListener('abort', abort, { once: true })
        worker.onerror = fail
        worker.onmessageerror = fail
        worker.onmessage = ({ data }) => data.error ? reject(Error(data.error)) : resolve(data.result)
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
        { source, edit, width, height, maxEdge, hardware: hardwareEnabled() }, signal,
      )
      return {
        ...info, release,
        encode: (format, quality, nextSignal) => send<Blob>({ format, quality }, nextSignal),
      }
    } catch (error) {
      release()
      throw error
    }
  })
}
