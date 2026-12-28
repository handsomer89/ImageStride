import PreviewWorker from './previewWorker?worker&inline'
import type { PreviewJob } from './previewWorker'
import type { Edit, Photo } from '../../core/model'
import type { PrecisionBackend } from './pipeline'
import type { RawLinearFrame } from './surface'
import { fullSize } from '../fullSize'
import { budgetFor, openInput, rememberRaw } from './input'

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
  private next?: Pick<Preview, 'edit' | 'draft' | 'hardware'>
  private last?: Preview
  private controller = new AbortController()
  private release?: () => void
  private check?: number
  private fail?: (reason: unknown) => void
  private onFrame: (frame: Preview) => void
  private onError: (error: unknown) => void

  constructor(photo: Photo, onFrame: (frame: Preview) => void, onError: (error: unknown) => void) {
    this.onFrame = onFrame
    this.onError = onError
    const { signal } = this.controller
    void fullSize.run(signal, async () => {
      const { width, height } = photo
      const { allowed, cache, edge, draft } = await budgetFor(photo)
      if (!allowed) throw Error('可用内存不足')
      const { source, revision } = await openInput(photo, signal, false)
      signal.throwIfAborted()
      const { original } = await this.request<{ original?: RawLinearFrame }>({
        source, width, height, edge, draft, retain: cache && !!revision,
      })
      signal.throwIfAborted()
      if (original && revision) {
        this.release = rememberRaw(photo, original, revision)
        this.check = window.setInterval(() => {
          void budgetFor(photo).then(({ cache }) => {
            if (!cache) this.dropOriginal()
          })
        }, 10_000)
      }
      this.ready = true
      this.flush()
    }).catch((error) => this.failed(error))
  }

  private request<T>(data: PreviewJob) {
    const worker = this.worker
    let timer = 0
    return new Promise<T>((resolve, reject) => {
      this.fail = reject
      const failed = () => reject(Error('无法读取或处理高精度原片'))
      worker.onerror = worker.onmessageerror = failed
      worker.onmessage = ({ data }) => data.error ? reject(Error(data.error)) : resolve(data)
      timer = window.setTimeout(failed, 300_000)
      worker.postMessage(data, 'source' in data && !(data.source instanceof Blob) ? [data.source.data] : [])
    }).finally(() => {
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
    if (last?.edit === job.edit && last.draft === job.draft && last.hardware === job.hardware) {
      this.onFrame(last)
      return
    }
    this.active = true
    void this.request<Bitmaps>({ ...job, base }).then(({ original, edited, backend }) => {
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
    this.worker.terminate()
    this.last = this.next = undefined
  }
}
