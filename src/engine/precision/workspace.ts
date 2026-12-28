import { rasters } from '../rasterBudget'
import { sameEdit } from '../../core/equality'
import { rememberLinearNoise } from '../develop/reference'
import type { NoiseMeasurement } from '../develop/meter'
import { decodeVariant } from '../develop/settings'
import { connectNoise } from './noiseBridge'
import PreviewWorker from './previewWorker?worker&inline'
import type { PreviewJob } from './previewWorker'
import type { Edit, Photo } from '../../core/model'
import type { PrecisionBackend } from './pipeline'
import type { RawLinearFrame } from './surface'
import { fullSize } from '../fullSize'
import { withPrecisionBudget, budgetFor, openInput, rememberRaw } from './input'

export type Preview = {
  original: HTMLCanvasElement
  processed: HTMLCanvasElement
  backend: PrecisionBackend
  edit: Edit
  draft: boolean
  hardware: boolean
}
type Bitmaps = { original?: ImageBitmap; edited: ImageBitmap; backend: PrecisionBackend }

function canvasFor(bitmap: ImageBitmap) {
  try {
    const canvas = document.createElement('canvas')
    canvas.width = bitmap.width
    canvas.height = bitmap.height
    // Several tools read the 2D context for inference or colour sampling.
    canvas.getContext('2d', { willReadFrequently: true })!.drawImage(bitmap, 0, 0)
    return canvas
  } finally {
    bitmap.close()
  }
}

// One worker and at most one outstanding render per selected source. During
// a drag replace the waiting request and still publish frames as they arrive.
export class PrecisionWorkspace {
  private worker = new PreviewWorker()
  private active = false
  private ready = false
  private measurement?: NoiseMeasurement
  private next?: Pick<Preview, 'edit' | 'draft' | 'hardware'>
  private last?: Preview
  private controller = new AbortController()
  private releaseProxy?: () => void
  private release?: () => void
  private check?: number
  private fail?: (reason: unknown) => void
  private onFrame: (frame: Preview) => void
  private onError: (error: unknown) => void

  constructor(photo: Photo, onFrame: (frame: Preview) => void, onError: (error: unknown) => void) {
    this.onFrame = onFrame
    this.onError = onError
    const { signal } = this.controller
    void fullSize.run(signal, () => withPrecisionBudget(photo, signal, async ({ cache, edge, draft }) => {
      const { width, height } = photo
      const { source, revision } = await openInput(photo, signal, false)
      signal.throwIfAborted()
      const { original, noise } = await this.request<{ original?: RawLinearFrame; noise: NoiseMeasurement }>({
        source, width, height, edge, draft, retain: cache && !!revision,
      })
      signal.throwIfAborted()
      const pixels = (side: number) => width * height * Math.min(1, side / Math.max(width, height)) ** 2
      this.releaseProxy = rasters.retain(Math.ceil(6 * (pixels(edge) + pixels(draft))))
      if (original && revision) {
        const unpin = rasters.retain(original.data.byteLength)
        const drop = rememberRaw(photo, original, revision)
        this.release = () => { drop(); unpin() }
        this.check = window.setInterval(() => {
          void budgetFor(photo).then(({ cache }) => {
            if (!cache) this.dropOriginal()
          })
        }, 10_000)
      }
      this.measurement = noise
      this.ready = true
      this.flush()
    }, true)).catch((error) => this.failed(error))
  }

  private request<T>(data: PreviewJob) {
    const worker = this.worker
    let timer = 0
    let noise: ReturnType<typeof connectNoise>
    return new Promise<T>((resolve, reject) => {
      this.fail = reject
      const failed = () => reject(Error('无法读取或处理高精度原片'))
      worker.onerror = worker.onmessageerror = failed
      worker.onmessage = ({ data }) => data.error ? reject(Error(data.error)) : resolve(data)
      const touch = () => {
        window.clearTimeout(timer)
        timer = window.setTimeout(failed, 300_000)
      }
      if ('edit' in data) noise = connectNoise(data.edit, data.hardware, this.controller.signal, touch)
      touch()
      const transfer: Transferable[] = 'source' in data && !(data.source instanceof Blob) ? [data.source.data] : []
      if (noise) transfer.push(noise.link.port)
      worker.postMessage(noise ? { ...data, noise: noise.link } : data, transfer)
    }).finally(() => {
      noise?.close()
      this.fail = undefined
      window.clearTimeout(timer)
      worker.onmessage = worker.onmessageerror = worker.onerror = null
    })
  }

  render(edit: Edit, draft: boolean, hardware: boolean) {
    this.next = { edit, draft, hardware }
    this.flush()
  }

  private flush() {
    if (this.active || !this.ready || !this.next || this.controller.signal.aborted) return
    const job = this.next
    this.next = undefined
    const last = this.last
    const base = !last || last.edit.rotation !== job.edit.rotation || last.edit.mirror !== job.edit.mirror
    // Layers and crop are composited by Viewer. Moving a watermark must
    // neither clone its bitmap into the worker nor reprocess the photograph.
    const previewEdit = (edit: Edit) => ({ ...edit, layers: undefined, crop: null })
    const edit = previewEdit(job.edit)
    if (last && last.draft === job.draft && last.hardware === job.hardware &&
      (last.edit === job.edit || sameEdit(previewEdit(last.edit), edit))) {
      this.last = { ...last, ...job }
      this.onFrame(this.last)
      return
    }
    this.active = true
    void this.request<Bitmaps>({ ...job, edit, base }).then(({ original, edited, backend }) => {
      if (this.controller.signal.aborted) {
        original?.close()
        edited.close()
        return
      }
      const frame = {
        ...job, backend,
        original: original ? canvasFor(original) : last!.original,
        processed: canvasFor(edited),
      }
      if (original && this.measurement) rememberLinearNoise(frame.original, this.measurement, decodeVariant(job.edit.develop))
      this.last = frame
      this.onFrame(frame)
      this.active = false
      this.flush()
    }).catch((error) => this.failed(error))
  }

  private failed(error: unknown) {
    if (!this.controller.signal.aborted) {
      this.dispose()
      this.onError(error)
    }
  }
  private dropOriginal() {
    window.clearInterval(this.check)
    this.release?.()
    this.release = undefined
  }
  dispose() {
    this.controller.abort()
    this.fail?.(this.controller.signal.reason)
    this.dropOriginal()
    this.releaseProxy?.()
    this.worker.terminate()
    this.last = this.next = undefined
  }
}
