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
import type { LinearSurface, RawLinearFrame } from './surface'
import { fullSize } from '../fullSize'
import { withPrecisionBudget, budgetFor, openInput, rememberRaw, revisionOf, sourceKey } from './input'
import { RecentRaw, recentRawBudget } from './recent'
import type { Memory } from '../analysisSize'
import { desktop } from '../../platform/desktop'

export type Preview = {
  original: HTMLCanvasElement
  processed: HTMLCanvasElement
  backend: PrecisionBackend
  edit: Edit
  draft: boolean
  hardware: boolean
}
type Bitmaps = { original?: ImageBitmap; edited: ImageBitmap; backend: PrecisionBackend }
type SavedProxy = { ready: Promise<LinearSurface | undefined>; cancel?: () => void }
type Parked = {
  source?: RawLinearFrame
  revision: string
  display?: { proxy: SavedProxy; bytes: number; edge: number; noise: NoiseMeasurement; frame: Preview }
}

// Keep the stable RGB16 pixels, not a worker, device or model per photo.
// The UI can switch immediately. A return during handoff awaits this message.
function park(worker: Worker): SavedProxy {
  const saved: SavedProxy = { ready: Promise.resolve(undefined) }
  saved.ready = new Promise(resolve => {
    const timer = window.setTimeout(() => finish(), 3000)
    const finish = (surface?: LinearSurface) => {
      window.clearTimeout(timer)
      saved.cancel = undefined
      worker.onmessage = worker.onmessageerror = worker.onerror = null
      worker.terminate()
      resolve(surface)
    }
    saved.cancel = () => finish()
    worker.onmessage = ({ data }) => finish(data.stable)
    worker.onerror = worker.onmessageerror = saved.cancel
    try {
      worker.postMessage({ park: true } satisfies PreviewJob)
    } catch { finish() }
  })
  return saved
}

export class WorkspaceHistory extends RecentRaw<Parked> {
  private memory?: Memory
  private working = 0
  private background = false
  constructor() {
    super(entry => entry.display?.proxy.cancel?.())
  }
  pressure(working: number, background: boolean) {
    this.working = working
    this.background = background
    this.sample(this.memory)
  }
  sample(memory?: Memory) {
    this.memory = memory
    this.resize(recentRawBudget(memory, desktop?.compact ?? true,
      desktop?.memoryProfile === 'auto' && !desktop.limitDetail, this.working, this.background))
  }
}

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
  private worker?: Worker
  private paused?: LinearSurface
  private pending?: Parked
  private active = false
  private ready = false
  private measurement?: NoiseMeasurement
  private next?: Pick<Preview, 'edit' | 'draft' | 'hardware'>
  private last?: Preview
  private controller = new AbortController()
  private releaseProxy?: () => void
  private resident?: ReturnType<typeof rememberRaw>
  private key: string
  private revision?: string
  private edge = 0
  private draftEdge = 0
  private proxyBytes = 0
  private check?: number
  private fail?: (reason: unknown) => void
  private onFrame: (frame: Preview) => void
  private onError: (error: unknown) => void

  constructor(photo: Photo, recent: WorkspaceHistory, onFrame: (frame: Preview) => void, onError: (error: unknown) => void) {
    this.onFrame = onFrame
    this.onError = onError
    this.key = sourceKey(photo)
    this.pending = recent.take(this.key)
    void fullSize.run(this.controller.signal, () => this.open(photo, recent),
      this.pending?.display ? 0 : photo.width * photo.height * 48).catch(error => this.failed(error))
  }

  private async open(photo: Photo, recent: WorkspaceHistory) {
    const { signal } = this.controller
    const { width, height } = photo
    const prior = this.pending
    // A metadata-only validation suffices to show the cached view. Do not
    // make a warm hit wait behind a sensor-sized raster reservation.
    const hit = prior && prior.revision === await revisionOf(photo, signal) ? prior : undefined
    signal.throwIfAborted()
    const stable = await hit?.display?.proxy.ready
    signal.throwIfAborted()
    let original: RawLinearFrame | undefined, revision: string | undefined
    if (hit?.display && stable) {
      const { cache, memory, draft } = await budgetFor(photo)
      signal.throwIfAborted()
      recent.sample(memory)
      this.edge = hit.display.edge
      this.draftEdge = draft
      this.paused = stable
      this.last = hit.display.frame
      this.measurement = hit.display.noise
      if (cache) original = hit.source
      revision = hit.revision
    } else {
      this.pending = undefined
      prior?.display?.proxy.cancel?.()
      await withPrecisionBudget(photo, signal, async ({ cache, edge, draft, memory }) => {
        recent.sample(memory)
        this.edge = edge
        this.draftEdge = draft
        const input = hit?.source ? { source: hit.source, revision: hit.revision } :
          await openInput(photo, signal, { reuse: false })
        signal.throwIfAborted()
        revision = input.revision
        this.worker = new PreviewWorker()
        const loaded = await this.request<{ original?: RawLinearFrame; noise: NoiseMeasurement }>({
          source: input.source, width, height, edge, draft, retain: cache && !!revision,
        })
        signal.throwIfAborted()
        original = loaded.original
        this.measurement = loaded.noise
      }, true)
    }
    signal.throwIfAborted()
    this.pending = undefined
    const pixels = (side: number) => width * height * Math.min(1, side / Math.max(width, height)) ** 2
    this.proxyBytes = stable?.data.byteLength ?? Math.ceil(6 * pixels(this.edge))
    this.releaseProxy = rasters.retain(this.proxyBytes + Math.ceil(6 * pixels(this.draftEdge)))
    if (photo.raw && revision) {
      this.revision = revision
      this.resident = rememberRaw(photo, original, revision)
      this.watchOriginal(photo)
    }
    this.ready = true
    this.flush()
  }

  private async request<T>(data: PreviewJob) {
    if (this.paused) {
      const resume = this.paused
      this.worker = new PreviewWorker()
      this.worker.postMessage({ resume, edge: this.edge, draft: this.draftEdge } satisfies PreviewJob,
        [resume.data.buffer])
      this.paused = undefined
    }
    const worker = this.worker!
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
  private watchOriginal(photo: Photo) {
    this.check = window.setInterval(() => {
      void budgetFor(photo).then(({ cache }) => {
        if (!cache) this.resident?.trim()
      })
    }, 10_000)
  }
  dispose(recent?: RecentRaw<Parked>) {
    if (this.controller.signal.aborted) return
    this.controller.abort()
    this.fail?.(this.controller.signal.reason)
    window.clearInterval(this.check)
    const source = this.resident?.release()
    this.resident = undefined
    this.releaseProxy?.()
    const { worker, last, revision, measurement, edge } = this
    if (this.pending) {
      if (recent) recent.store(this.key, this.pending, this.pending.display?.bytes ?? 0)
      else this.pending.display?.proxy.cancel?.()
      this.pending = undefined
    } else if (recent && revision) {
      const entry: Parked = { source, revision }
      let displayBytes = 0
      if ((this.paused || worker) && measurement && last && !last.draft && this.ready && !this.active && !this.next) {
        const proxy = this.paused ? { ready: Promise.resolve(this.paused) } : park(worker!)
        const canvases = [last.original, last.processed].reduce((n, c) => n + c.width * c.height * 4, 0)
        displayBytes = this.proxyBytes + canvases
        entry.display = { proxy, edge, noise: measurement, frame: last, bytes: displayBytes }
      } else worker?.terminate()
      recent.store(this.key, entry, displayBytes)
    } else worker?.terminate()
    this.worker = undefined
    this.paused = undefined
    this.last = this.next = undefined
  }
}
