import { workingEdge, windowDemand } from '../displayDemand'
import { effectBudget } from '../previewMemory'
import { rasters } from '../rasterBudget'
import { sameEdit } from '../../core/equality'
import { rememberLinearNoise } from '../develop/reference'
import type { NoiseMeasurement } from '../develop/meter'
import { decodeVariant, denoiseKey } from '../develop/settings'
import { connectNoise } from './noiseBridge'
import PreviewWorker from './previewWorker?worker&inline'
import type { PreviewJob, SavedPixels } from './previewWorker'
import type { Edit, Photo } from '../../core/model'
import type { PrecisionBackend } from './pipeline'
import type { RawLinearFrame } from './surface'
import { fullSize } from '../fullSize'
import { withPrecisionBudget, budgetFor, budgetFromSample, hasResident, openInput, rememberRaw, revisionOf, sourceKey } from './input'
import { RecentRaw, recentRawBudget, type Returning } from './recent'
import type { Memory } from '../analysisSize'
import { desktop } from '../../platform/desktop'

export type Preview = {
  original: HTMLCanvasElement
  processed: HTMLCanvasElement
  backend: PrecisionBackend
  edit: Edit
  draft: boolean
  hardware: boolean
  adapter?: string
}
type Bitmaps = { hasSelected: boolean; retained?: number; original?: ImageBitmap; edited: ImageBitmap; backend: PrecisionBackend }
type Request = Pick<Preview, 'edit' | 'draft' | 'hardware' | 'adapter'> & { display?: number }
type InFlight = { key: string; draft: boolean; noise?: ReturnType<typeof connectNoise>; cancelled?: boolean }
type OnError = (error: unknown, noiseKey?: string) => void

type SavedProxy = { ready: Promise<SavedPixels | undefined>; cancel?: () => void }
type Parked = {
  source?: RawLinearFrame
  returning?: Returning<RawLinearFrame>
  revision: string
  display?: { proxy: SavedProxy; bytes: number; edge: number; noise: NoiseMeasurement; frame?: Preview }
}

// Keep the stable RGB16 pixels, not a worker, device or model per photo.
// The UI can switch immediately. A return during handoff awaits this message.
function park(worker: Worker, rendering: boolean): SavedProxy {
  const saved: SavedProxy = { ready: Promise.resolve(undefined) }
  saved.ready = new Promise(resolve => {
    const timer = window.setTimeout(() => finish(), 3000)
    const finish = (surface?: SavedPixels) => {
      window.clearTimeout(timer)
      saved.cancel = undefined
      worker.onmessage = worker.onmessageerror = worker.onerror = null
      worker.terminate()
      resolve(surface)
    }
    const transfer = () => {
      try {
        worker.postMessage({ park: true } satisfies PreviewJob)
      } catch { finish() }
    }
    saved.cancel = () => finish()
    worker.onerror = worker.onmessageerror = saved.cancel
    worker.onmessage = ({ data }) => {
      if (!rendering) return finish(data.stable ? data : undefined)
      // The worker may still be using stable across an async GPU/AI pass.
      // Wait for its last reply (also sent on cancellation) before moving
      // that buffer. This result belongs to the photo we just left.
      data.original?.close()
      data.edited?.close()
      rendering = false
      transfer()
    }
    if (!rendering) transfer()
  })
  return saved
}

export class WorkspaceHistory extends RecentRaw<Parked> {
  private working = 0
  private background = false
  constructor() {
    super(entry => entry.display?.proxy.cancel?.())
  }
  pressure(working: number, background: boolean, memory?: Memory) {
    this.working = working
    this.background = background
    this.sample(memory)
  }
  initialEffects(memory?: Memory) {
    // Browsers have no desktop pressure monitor. Disable optional caches
    // there without asking the worker to tear down its GPU every frame.
    if (!memory && !desktop?.previewMemory) return
    return effectBudget(memory, this.working, this.background).effects
  }
  sample(memory?: Memory) {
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
  private paused?: SavedPixels
  private pending?: Parked
  private active?: InFlight
  private ready = false
  private measurement?: NoiseMeasurement
  private next?: Request
  private last?: Preview
  private controller = new AbortController()
  private releaseProxy?: () => void
  private effects?: number
  private retained = 0
  private releaseEffects?: () => void
  private releaseNoise?: () => void
  private resident?: ReturnType<typeof rememberRaw>
  private returning?: Returning<RawLinearFrame>
  private desired?: { target: number; signal: AbortSignal }
  private fitting?: AbortController
  private key: string
  private revision?: string
  private edge = 0
  private draftEdge = 0
  private proxyBytes = 0
  private photo: Photo
  private fail?: (reason: unknown) => void
  private onFrame: (frame: Preview) => void
  private onError: OnError

  constructor(photo: Photo, recent: WorkspaceHistory, onFrame: (frame: Preview) => void, onError: OnError,
    onRead?: () => void, fitDemand = 0) {
    this.photo = photo
    this.onFrame = onFrame
    this.onError = onError
    this.key = sourceKey(photo)
    this.pending = recent.take(this.key)
    void fullSize.run(this.controller.signal, () => this.open(photo, recent, fitDemand, onRead),
      this.pending?.display ? 0 : photo.width * photo.height * 48).catch(error => this.failed(error))
  }

  private async open(photo: Photo, recent: WorkspaceHistory, fitDemand: number, onRead?: () => void) {
    const { signal } = this.controller
    const { width, height } = photo
    const prior = this.pending
    // A metadata-only validation suffices to show the cached view. Do not
    // make a warm hit wait behind a sensor-sized raster reservation.
    const hit = prior && prior.revision === await revisionOf(photo, signal) ? prior : undefined
    signal.throwIfAborted()
    const pixelsInMemory = await hit?.display?.proxy.ready
    signal.throwIfAborted()
    let original: RawLinearFrame | undefined, revision: string | undefined
    if (hit?.display && pixelsInMemory) {
      const { cache, memory, draft } = await budgetFor(photo)
      signal.throwIfAborted()
      recent.sample(memory)
      this.effects ??= recent.initialEffects(memory)
      this.edge = hit.display.edge
      this.draftEdge = draft
      this.paused = pixelsInMemory
      this.last = hit.display.frame
      this.measurement = hit.display.noise
      if (cache) {
        original = hit.source
        this.returning = hit.returning
      }
      revision = hit.revision
    } else {
      this.pending = undefined
      prior?.display?.proxy.cancel?.()
      await withPrecisionBudget(photo, signal, async ({ cache, edge, draft, memory }) => {
        recent.sample(memory)
        this.edge = memory ? workingEdge(edge, fitDemand || windowDemand(), width, height,
          !!desktop?.limitDetail || (!!desktop?.compact && desktop.memoryProfile !== 'auto'), memory) : edge
        this.draftEdge = draft
        if (!hit?.source) onRead?.()
        const input = hit?.source ? { source: hit.source, revision: hit.revision } :
          await openInput(photo, signal, { reuse: false })
        signal.throwIfAborted()
        revision = input.revision
        // Pressure can arrive while the decoder still owns the source.
        // A new worker has seen no budget yet, even when the value is unchanged.
        this.effects ??= recent.initialEffects(memory)
        this.worker = new PreviewWorker()
        this.worker.postMessage({ effects: this.effects } satisfies PreviewJob)
        const loaded = await this.request<{ original?: RawLinearFrame; noise: NoiseMeasurement }>({
          source: input.source, width, height, edge: this.edge, draft, retain: cache && !!revision,
        })
        signal.throwIfAborted()
        original = loaded.original
        this.measurement = loaded.noise
      }, true)
    }
    signal.throwIfAborted()
    this.pending = undefined
    const pixels = (side: number) => width * height * Math.min(1, side / Math.max(width, height)) ** 2
    this.proxyBytes = pixelsInMemory?.stable.data.byteLength ?? Math.ceil(6 * pixels(this.edge))
    this.releaseProxy = rasters.retain(this.proxyBytes * 2)
    if (pixelsInMemory?.denoised) this.releaseNoise = rasters.retain(pixelsInMemory.denoised.input.data.byteLength)
    if (photo.raw && revision) {
      this.revision = revision
      this.resident = rememberRaw(photo, original, revision, this.returning, () => {
        this.returning = undefined
        this.tryFit()
      })
    }
    this.ready = true
    this.flush()
  }

  private account(bytes: number) {
    if (this.retained === bytes) return
    const old = this.releaseEffects
    this.retained = bytes
    this.releaseEffects = bytes ? rasters.retain(bytes) : undefined
    old?.()
  }

  private async request<T>(data: PreviewJob, candidate?: Worker) {
    if (!candidate && this.paused) {
      const resume = this.paused
      this.worker = new PreviewWorker()
      const transfer: Transferable[] = [resume.stable.data.buffer]
      if (resume.denoised) transfer.push(resume.denoised.input.data.buffer)
      this.worker.postMessage({ resume, edge: this.edge, draft: this.draftEdge } satisfies PreviewJob,
        transfer)
      this.paused = undefined
      this.worker.postMessage({ effects: this.effects } satisfies PreviewJob)
    }
    const worker = candidate ?? this.worker!
    let timer = 0
    let noise: ReturnType<typeof connectNoise>
    let receive: Worker['onmessage']
    return new Promise<T>((resolve, reject) => {
      if (!candidate) this.fail = reject
      const failed = () => reject(Error('无法读取或处理高精度原片'))
      worker.onerror = worker.onmessageerror = failed
      worker.onmessage = receive = ({ data }) => data.error ? reject(Error(data.error)) : resolve(data)
      const touch = () => {
        window.clearTimeout(timer)
        timer = window.setTimeout(failed, candidate ? 15_000 : 300_000)
      }
      if ('edit' in data) {
        noise = connectNoise(data.edit, data.hardware, this.controller.signal, touch, data.adapter)
        if (this.active) this.active.noise = noise
      }
      touch()
      const transfer: Transferable[] = 'source' in data && !(data.source instanceof Blob) ? [data.source.data] : []
      if (noise) transfer.push(noise.link.port)
      worker.postMessage(noise ? { ...data, noise: noise.link } : data, transfer)
    }).finally(() => {
      noise?.close()
      if (!candidate) this.fail = undefined
      window.clearTimeout(timer)
      // dispose() can already have handed this worker to the history cache.
      if (worker.onmessage === receive) worker.onmessage = worker.onmessageerror = worker.onerror = null
    })
  }

  // Keep the previous worker and its display usable until a larger RGB16
  // grid is ready. Only the resident sensor moves, never a second full copy.
  fit(target: number, controller: AbortController) {
    this.desired = { target, signal: controller.signal }
    this.fitting?.abort()
    this.tryFit()
  }

  private tryFit() {
    const { photo, last, resident, desired } = this
    if (!desired || desired.signal.aborted || this.controller.signal.aborted || this.fitting ||
        !last || !resident || last.draft || this.active || desired.target <= this.edge ||
        desktop?.limitDetail || (desktop?.compact && desktop.memoryProfile !== 'auto') ||
        !hasResident(photo)) return
    const { width, height } = photo
    const { target } = desired
    // The view can outlive a speculative reservation. A foreground job can
    // revoke this attempt without losing the current physical pixel demand.
    const controller = new AbortController()
    if (!fullSize.reserve(controller)) return
    this.fitting = controller
    const cancel = () => controller.abort()
    desired.signal.addEventListener('abort', cancel, { once: true })
    const { signal } = controller
    const stale = () => signal.aborted || this.last !== last || this.active
    let admitted = false
    void withPrecisionBudget(photo, signal, async ({ memory, cache, draft }) => {
      if (!memory || !cache || stale()) return
      admitted = true
      const edge = workingEdge(this.edge, target, width, height, false, memory)
      if (edge <= this.edge || await revisionOf(photo, signal) !== this.revision || stale()) return
      const worker = new PreviewWorker()
      try {
        const loan = resident.borrow()
        if (!loan) return
        this.returning = loan
        let original = loan.source
        try {
          const loaded = await this.request<{ original?: RawLinearFrame }>({
            source: loan.source, width, height, edge, draft, retain: true,
          }, worker)
          if (!loaded.original) return
          original = loaded.original
        } finally {
          // A superseded request still returns its loan. A detached buffer
          // after a worker failure only releases the old reservation.
          loan.restore(original)
        }
        if (stale() || !hasResident(photo)) return
        worker.postMessage({ effects: this.effects } satisfies PreviewJob)
        this.worker?.terminate()
        this.worker = worker
        this.paused = undefined
        this.account(0)
        this.releaseProxy?.()
        this.releaseNoise?.()
        this.releaseNoise = undefined
        this.desired = undefined
        this.edge = edge
        this.draftEdge = draft
        const scale = Math.min(1, edge / Math.max(width, height))
        this.proxyBytes = Math.round(width * scale) * Math.round(height * scale) * 6
        this.releaseProxy = rasters.retain(this.proxyBytes * 2)
        this.last = undefined
        this.render(last.edit, false, last.hardware, last.adapter)
      } finally {
        if (worker !== this.worker) worker.terminate()
      }
    }).catch(() => {}).finally(() => {
      desired.signal.removeEventListener('abort', cancel)
      // Recheck only a newer view or edit immediately. A budget denial
      // waits for the shared monitor, a revision mismatch ends the request.
      const changed = this.desired !== desired || this.last !== last
      if (!changed && admitted && !stale()) this.desired = undefined
      controller.abort()
      this.fitting = undefined
      if (changed) this.tryFit()
    })
  }

  render(edit: Edit, draft: boolean, hardware: boolean, adapter?: string, display?: number) {
    this.next = { edit, draft, hardware, adapter, display }
    const current = this.active
    // A history jump can remove or replace the model. Colour-only changes
    // share an in-flight pass, just as they share a completed denoise.
    if (current?.noise && (current.key !== denoiseKey(edit, hardware, adapter) || (current.draft && !draft))) {
      current.cancelled = true
      current.noise.close()
    }
    this.flush()
  }

  suspend() {
    this.next = undefined
    if (this.active) {
      this.active.cancelled = true
      this.active.noise?.close()
    }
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
    if (last && (!job.draft || Math.max(last.processed.width, last.processed.height) >= (job.display ?? 0)) &&
      last.draft === job.draft && last.hardware === job.hardware && last.adapter === job.adapter &&
      (last.edit === job.edit || sameEdit(previewEdit(last.edit), edit))) {
      this.last = { ...last, ...job }
      this.onFrame(this.last)
      this.tryFit()
      return
    }
    const current: InFlight = { key: denoiseKey(job.edit, job.hardware, job.adapter), draft: job.draft }
    this.active = current
    if (current.key) this.releaseNoise ??= rasters.retain(this.proxyBytes)
    void this.request<Bitmaps>({ ...job, edit, base }).then(({ original, edited, backend, retained, hasSelected }) => {
      if (!this.controller.signal.aborted) this.account(Math.min(retained ?? 0, this.effects ?? 0))
      this.active = undefined
      if (!hasSelected) {
        this.releaseNoise?.()
        this.releaseNoise = undefined
      }
      if (this.controller.signal.aborted || current.cancelled || (this.next && !this.next.draft)) {
        original?.close()
        edited.close()
        this.flush()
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
      this.flush()
      this.tryFit()
    }).catch((error) => {
      this.active = undefined
      if (this.controller.signal.aborted) return
      if (current.key && error instanceof Error && error.message === 'AI 降噪失败') {
        // Closing the per-request port also wakes the waiting worker. A
        // model failure leaves its RGB16 working pixels intact for retry.
        if (current.cancelled) return this.flush()
        this.next = undefined
        this.onError(current.noise?.failure ? Error(current.noise.failure) : error, current.key)
      } else this.failed(error)
    })
  }

  private failed(error: unknown) {
    if (!this.controller.signal.aborted) {
      this.dispose()
      this.onError(error)
    }
  }
  pressure(memory: Memory | undefined, working: number, background: boolean) {
    if (this.controller.signal.aborted) return
    const { effects } = effectBudget(memory, working, background)
    if (this.effects !== effects) {
      this.effects = effects
      this.worker?.postMessage({ effects } satisfies PreviewJob)
      if (this.retained > effects) this.account(effects)
    }
    if (!this.resident) return
    if (!memory || background) {
      this.returning = undefined
      return this.resident.trim()
    }
    // A short reservation already has priority over nearby photos. Keep
    // the current sensor available to lend to that job if it still fits.
    const live = { ...memory, availableGiB: memory.availableGiB - working / 1024 ** 3 }
    if (budgetFromSample(this.photo, live).cache) {
      if (!working) this.tryFit()
    } else if (!working || live.availableGiB < 1.75) {
      this.returning = undefined
      this.resident.trim()
    }
  }
  dispose(recent?: RecentRaw<Parked>) {
    if (this.controller.signal.aborted) return
    this.controller.abort()
    this.fitting?.abort()
    this.desired = undefined
    this.fail?.(this.controller.signal.reason)
    const source = this.resident?.release()
    this.resident = undefined
    this.account(0)
    this.releaseProxy?.()
    this.releaseNoise?.()
    const { worker, last, revision, measurement, edge } = this
    if (this.pending) {
      if (recent) recent.store(this.key, this.pending, this.pending.display?.bytes ?? 0)
      else this.pending.display?.proxy.cancel?.()
      this.pending = undefined
    } else if (recent && revision) {
      const entry: Parked = { source, revision, returning: this.returning }
      let displayBytes = 0
      if ((this.paused || worker) && measurement && this.ready) {
        const proxy = this.paused ? { ready: Promise.resolve(this.paused) } : park(worker!, !!this.fail)
        // Even before the first committed display we can reuse the decoded
        // pixels. flush() validates the edit before publishing a saved frame.
        const frame = last?.draft ? undefined : last
        const canvases = frame ? [frame.original, frame.processed].reduce((n, c) => n + c.width * c.height * 4, 0) : 0
        displayBytes = this.proxyBytes * (this.releaseNoise ? 2 : 1) + canvases
        entry.display = { proxy, edge, noise: measurement, frame, bytes: displayBytes }
      } else worker?.terminate()
      recent.store(this.key, entry, displayBytes)
    } else worker?.terminate()
    this.worker = undefined
    this.paused = undefined
    this.last = this.next = undefined
  }
}
