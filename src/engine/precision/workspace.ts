import { GpuBudget, tileBytes, type GpuLease } from './gpuBudget'
import { effectBudget, precisionBytes } from '../previewMemory'
import { rasters } from '../rasterBudget'
import { sameEdit } from '../../core/equality'
import { rememberLinearNoise } from '../develop/reference'
import type { NoiseMeasurement } from '../develop/meter'
import { decodeVariant, denoiseKey } from '../develop/settings'
import { connectNoise } from './noiseBridge'
import PreviewWorker from './previewWorker?worker&inline'
import type { PreviewJob, SavedPixels } from './previewWorker'
import { blank, type Edit, type Photo } from '../../core/model'
import type { PrecisionBackend } from './pipeline'
import type { PrecisionSource } from './surface'
import { fullSize } from '../fullSize'
import { withPrecisionBudget, budgetFor, budgetFromSample, openInput, rememberSource, revisionOf, sourceKey } from './input'
import { RecentPhotos, recentPhotoBudget } from './recent'
import { portraitEdge, type Memory } from '../analysisSize'
import { desktop } from '../../platform/desktop'

export type Preview = {
  original: HTMLCanvasElement
  processed: HTMLCanvasElement
  complete?: boolean
  backend: PrecisionBackend
  edit: Edit
  draft: boolean
  hardware: boolean
  adapter?: string
}
type Bitmaps = { complete?: boolean; gpu?: boolean; retained?: number; original?: ImageBitmap; edited: ImageBitmap; backend: PrecisionBackend }
type Request = Pick<Preview, 'edit' | 'draft' | 'hardware' | 'adapter'> & { display?: number }
function sameRequest(a: Request, b: Request) {
  return a.hardware === b.hardware && a.adapter === b.adapter && sameEdit(a.edit, b.edit)
}
type InFlight = { key: string; noise?: ReturnType<typeof connectNoise>; cancelled?: boolean }
type OnError = (error: unknown, noiseKey?: string) => void

type SavedProxy = { ready: Promise<SavedPixels | undefined>; cancel?: () => void }
type Parked = {
  source?: PrecisionSource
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

export class WorkspaceHistory extends RecentPhotos<Parked> {
  readonly gpu = new GpuBudget()
  private working = 0
  background = false
  private monitored?: Memory
  undoBytes = 0
  constructor() {
    super(entry => entry.display?.proxy.cancel?.())
  }
  pressure(working: number, background: boolean, memory?: Memory) {
    this.working = working
    this.background = background
    this.monitored = memory
    this.sample(memory)
    this.gpu.update(effectBudget(memory, working, background).effects)
  }
  initialEffects(memory?: Memory) {
    // Browsers have no desktop pressure monitor. Disable optional caches
    // there without asking the worker to tear down its GPU every frame.
    if (!memory && !desktop?.previewMemory) return
    this.gpu.tighten(effectBudget(memory, this.working, this.background).effects)
    return this.gpu.allowance()
  }
  sample(memory?: Memory) {
    // An unsmoothed reading on a quick switch may tighten the allowance,
    // but should not bypass the shared monitor's gradual recovery.
    if (memory && this.monitored?.ramGiB === memory.ramGiB &&
        this.monitored.availableGiB < memory.availableGiB) memory = this.monitored
    const budget = recentPhotoBudget(memory, desktop?.compact ?? true,
      desktop?.memoryProfile === 'auto' && !desktop.limitDetail, this.working, this.background)
    // Reserve part of the existing allowance for the current edit trail.
    this.undoBytes = this.background ? 0 : Math.min(128 * 1024 ** 2, Math.floor(budget.bytes / 16))
    this.resize({ ...budget, bytes: budget.bytes - this.undoBytes })
  }
}

function proxyGrid(width: number, height: number, edge: number) {
  const scale = Math.min(1, edge / Math.max(width, height))
  return [Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale))] as const
}

function proxySize(width: number, height: number, edge: number) {
  const [w, h] = proxyGrid(width, height, edge)
  return w * h * 6
}

function canvasFor(bitmap: ImageBitmap, draft = false) {
  try {
    const canvas = document.createElement('canvas')
    canvas.width = bitmap.width
    canvas.height = bitmap.height
    // Only committed canvases are read by the editor's colour and AI tools.
    canvas.getContext('2d', { willReadFrequently: !draft })!.drawImage(bitmap, 0, 0)
    return canvas
  } finally {
    bitmap.close()
  }
}

// One worker and at most one outstanding render per selected source. During
// a drag replace the waiting request and still publish frames as they arrive.
export class PrecisionWorkspace {
  private recent: WorkspaceHistory
  private frames: Array<Pick<Preview, 'processed' | 'backend'> & { edit: WeakSet<Edit>; release: () => void }> = []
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
  private lease?: GpuLease
  private get tile() {
    return tileBytes(...proxyGrid(this.photo.width, this.photo.height, this.edge))
  }
  private dropGpu() {
    this.lease?.release()
    this.lease = undefined
  }
  private allowance = (effects?: number) => {
    if (effects === this.effects) return
    this.effects = effects
    if (effects !== undefined && effects < this.tile) {
      this.dropGpu()
      this.trimFrames(0)
    }
    this.worker?.postMessage({ effects } satisfies PreviewJob)
    if (effects !== undefined && this.retained > effects) this.account(effects)
  }
  private retained = 0
  private releaseEffects?: () => void
  private releaseNoise?: () => void
  private resident?: ReturnType<typeof rememberSource>
  private key: string
  private revision?: string
  private edge = 0
  private proxyBytes = 0
  private photo: Photo
  private fail?: (reason: unknown) => void
  private onFrame: (frame: Preview) => void
  private onError: OnError

  constructor(photo: Photo, recent: WorkspaceHistory, onFrame: (frame: Preview) => void, onError: OnError,
    onRead?: () => void) {
    this.photo = photo
    this.recent = recent
    this.onFrame = onFrame
    this.onError = onError
    this.key = sourceKey(photo)
    // Keep the existing reservation while revision and worker handoff await.
    this.pending = recent.take(this.key, unpin => { this.releaseProxy = unpin })
    const warm = this.pending?.display
    void fullSize.run(this.controller.signal, () => this.open(photo, recent, onRead),
      warm ? 0 : precisionBytes(photo.width * photo.height)).catch(error => this.failed(error))
  }

  // Subscribe after decode. Fold any earlier pressure updates into the
  // first allowance rather than sending stale budgets to an idle worker.
  private startEffects(memory?: Memory) {
    this.effects = this.recent.initialEffects(memory)
    this.recent.gpu.preview = this.allowance
    this.worker?.postMessage({ effects: this.effects } satisfies PreviewJob)
  }

  private async open(photo: Photo, recent: WorkspaceHistory, onRead?: () => void) {
    const { signal } = this.controller
    const { width, height } = photo
    const prior = this.pending
    // A metadata-only validation suffices to show the cached view. Do not
    // make a warm hit wait behind a sensor-sized raster reservation.
    const hit = prior && prior.revision === await revisionOf(photo, signal) ? prior : undefined
    signal.throwIfAborted()
    const pixels = await hit?.display?.proxy.ready
    signal.throwIfAborted()
    let original: PrecisionSource | undefined, revision: string | undefined
    if (hit?.display && pixels) {
      // Restoring a verified working grid never waits for a new sensor or
      // changes its sampling because the window moved to another monitor.
      const { cache, memory } = await budgetFor(photo)
      signal.throwIfAborted()
      recent.sample(memory)
      this.startEffects(memory)
      this.edge = hit.display.edge
      this.paused = pixels
      this.last = hit.display.frame
      this.measurement = hit.display.noise
      if (cache) original = hit.source
      revision = hit.revision
    } else {
      this.pending = undefined
      prior?.display?.proxy.cancel?.()
      await withPrecisionBudget(photo, signal, async ({ cache, edge, memory }) => {
        recent.sample(memory)
        // Keep landmark resolution and the physical pane covered. The grid
        // stays fixed for this workspace, including during rapid gestures.
        this.edge = Math.min(edge, Math.max(portraitEdge, this.next?.display || edge))
        // Start the admitted worker while the original is being read.
        this.worker = new PreviewWorker()
        if (!hit?.source) onRead?.()
        const input = hit?.source ? { source: hit.source, revision: hit.revision } :
          await openInput(photo, signal, { reuse: false })
        signal.throwIfAborted()
        revision = input.revision
        this.startEffects(memory)
        const loaded = await this.request<{ original?: PrecisionSource; noise: NoiseMeasurement }>({
          source: input.source, width, height, edge: this.edge, retain: cache && !!revision,
        })
        signal.throwIfAborted()
        original = loaded.original
        this.measurement = loaded.noise
      }, true)
    }
    signal.throwIfAborted()
    this.pending = undefined
    this.proxyBytes = this.paused?.stable.data.byteLength ?? proxySize(width, height, this.edge)
    const releasePending = this.releaseProxy
    this.releaseProxy = rasters.retain(this.proxyBytes * 2)
    if (this.paused?.denoised) this.releaseNoise = rasters.retain(this.paused.denoised.input.data.byteLength)
    if (revision) {
      this.revision = revision
      this.resident = rememberSource(photo, original, revision)
    }
    releasePending?.()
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

  private async request<T>(data: PreviewJob) {
    if (this.paused) {
      const resume = this.paused
      this.worker = new PreviewWorker()
      const transfer: Transferable[] = [resume.stable.data.buffer]
      if (resume.denoised) transfer.push(resume.denoised.input.data.buffer)
      this.worker.postMessage({ resume } satisfies PreviewJob,
        transfer)
      this.paused = undefined
      this.worker.postMessage({ effects: this.effects } satisfies PreviewJob)
    }
    const worker = this.worker!
    let timer = 0
    let noise: ReturnType<typeof connectNoise>
    let receive: Worker['onmessage']
    return new Promise<T>((resolve, reject) => {
      this.fail = reject
      const failed = () => reject(Error('无法读取或处理高精度原片'))
      worker.onerror = worker.onmessageerror = failed
      worker.onmessage = receive = ({ data: reply }) => {
        // A failed first inference holds no grid. A failed replacement can
        // still own the previous result. Charge what the worker retained.
        if ('edit' in data && !reply.hasSelected) {
          this.releaseNoise?.()
          this.releaseNoise = undefined
        }
        if (reply.error) reject(Error(reply.error))
        else resolve(reply)
      }
      const touch = () => {
        window.clearTimeout(timer)
        timer = window.setTimeout(failed, 300_000)
      }
      if ('edit' in data) {
        noise = connectNoise(data.edit, data.hardware, this.controller.signal, touch, data.adapter)
        if (this.active) this.active.noise = noise
      }
      touch()
      const transfer: Transferable[] = 'source' in data ? [data.source.data] : []
      if (noise) transfer.push(noise.link.port)
      worker.postMessage(noise ? { ...data, noise: noise.link } : data, transfer)
    }).finally(() => {
      noise?.close()
      this.fail = undefined
      window.clearTimeout(timer)
      // dispose() can already have handed this worker to the history cache.
      if (worker.onmessage === receive) worker.onmessage = worker.onmessageerror = worker.onerror = null
    })
  }

  render(edit: Edit, draft: boolean, hardware: boolean, adapter?: string, display?: number) {
    // Don't show an old drag's reply after a commit and another drag.
    if (this.active && this.next && !this.next.draft) this.active.cancelled = true
    this.next = { edit, draft, hardware, adapter, display }
    if (!hardware && this.lease) {
      if (this.active) this.active.cancelled = true
      this.worker?.postMessage({ cancel: true } satisfies PreviewJob)
      this.dropGpu()
    }
    const current = this.active
    // A history jump can remove or replace the model. Colour-only changes
    // share an in-flight pass, just as they share a completed denoise.
    if (current?.noise && current.key !== denoiseKey(edit, hardware, adapter)) {
      current.cancelled = true
      current.noise.close()
    }
    this.flush()
  }

  suspend() {
    this.next = undefined
    if (this.lease) {
      this.worker?.postMessage({ cancel: true } satisfies PreviewJob)
      this.dropGpu()
    }
    if (this.active) {
      this.active.cancelled = true
      this.active.noise?.close()
    }
  }

  // All entries share the same original canvas and grid. Keep only
  // committed workspace results, never Viewer overlays or draft pixels.
  private trimFrames(budget = this.recent.undoBytes) {
    const grid = this.frames[0]?.processed
    if (!grid) return
    const bytes = Math.max(grid.width * grid.height * 4, 1024 ** 2)
    while (this.frames.length * bytes > budget) this.frames.shift()!.release()
  }

  private publish(frame: Preview) {
    const last = this.last
    if (last?.draft && !frame.draft) {
      // Cancelling a gesture may recommit the same immutable edit.
      const index = this.frames.findIndex(item => item.edit.has(frame.edit))
      if (index >= 0) this.frames.splice(index, 1)[0].release()
    }
    // Never replay an old GPU canvas after device loss during a gesture.
    const prior = last?.draft ? this.frames.at(-1) : last
    const backend = frame.backend
    const changed = !frame.draft && prior && (prior.processed.width !== frame.processed.width ||
      prior.processed.height !== frame.processed.height || prior.backend?.kind !== backend?.kind ||
      (prior.backend?.kind === 'webgpu' && backend?.kind === 'webgpu' &&
        (prior.backend.adapter !== backend.adapter || prior.backend.intermediate !== backend.intermediate)))
    if (!last || changed || frame.original !== last.original || frame.hardware !== last.hardware ||
        frame.adapter !== last.adapter || frame.edit.develop?.neural || last.edit.develop?.neural) {
      this.trimFrames(0)
    } else if (!last.draft && last.processed !== frame.processed) {
      const { processed, backend } = last
      const bytes = processed.width * processed.height * 4
      if (bytes > 0 && this.recent.undoBytes >= bytes) {
        // History replay restores the immutable edit object. Don't pin
        // its masks or embedded assets after the undo stack releases it.
        this.frames.push({ processed, backend, edit: new WeakSet([last.edit]), release: rasters.retain(bytes) })
        this.trimFrames()
      }
    }
    this.last = frame
    this.onFrame(frame)
  }

  private flush() {
    if (this.active || !this.ready || !this.next || this.controller.signal.aborted) return
    let job = this.next
    this.next = undefined
    const last = this.last
    const base = !last || last.edit.rotation !== job.edit.rotation || last.edit.mirror !== job.edit.mirror
    // Layers and crop are composited by Viewer. Moving a watermark must
    // neither clone its bitmap into the worker nor reprocess the photograph.
    const previewEdit = (edit: Edit) => ({ ...edit, layers: undefined, crop: null })
    const edit = previewEdit(job.edit)
    const blocked = job.hardware && !this.lease ? this.recent.gpu.blocked(this.tile) : undefined
    const reusable = (backend?: PrecisionBackend) => !job.hardware || (backend?.kind === 'webgpu' ? !blocked :
      !['memory', 'device', 'unavailable'].includes(backend?.reason ?? '') || backend?.reason === blocked)
    if (last && reusable(last.backend) &&
      (last.draft === job.draft || (last.complete && !job.draft)) && last.hardware === job.hardware && last.adapter === job.adapter &&
      (last.edit === job.edit || sameEdit(previewEdit(last.edit), edit))) {
      this.publish({ ...last, ...job })
      return
    }
    if (last && !base && !last.draft && !job.draft && last.hardware === job.hardware && last.adapter === job.adapter) {
      const index = this.frames.findIndex(item => item.edit.has(job.edit) && reusable(item.backend))
      if (index >= 0) {
        const [hit] = this.frames.splice(index, 1)
        hit.release()
        this.publish({ ...job, original: last.original, processed: hit.processed, backend: hit.backend })
        return
      }
    }
    const current: InFlight = { key: denoiseKey(job.edit, job.hardware, job.adapter) }
    this.active = current
    if (current.key) this.releaseNoise ??= rasters.retain(this.proxyBytes)
    const grant = job.hardware ? this.lease ?? this.recent.gpu.request(this.tile) : undefined
    const reason = typeof grant === 'string' ? grant : undefined
    const lease = typeof grant === 'object' ? grant : undefined
    this.lease = lease
    // A neutral, committed grid is already the original, including its
    // orientation. Don't render a second copy on a different backend.
    const neutral = base && !job.draft && sameEdit(edit, { ...blank(), rotation: edit.rotation, mirror: edit.mirror })
    const request = { ...job, edit, base: base && !neutral, blocked: reason, probe: lease?.probe }
    void this.request<Bitmaps>(request).then(({ original, edited, backend, gpu, retained, complete }) => {
      const revoked = lease && this.lease !== lease
      if (lease && !revoked) {
        lease.result(backend)
        if (!gpu) this.dropGpu()
      }
      if (revoked && backend.kind === 'webgpu' && !current.cancelled && !this.controller.signal.aborted) {
        this.next ??= job
        current.cancelled = true
      }
      if (!this.controller.signal.aborted) this.account(Math.min(retained ?? 0, this.effects ?? 0))
      this.active = undefined
      // A click often releases while its exact working grid is still rendering.
      // Publish it once. Model passes still need to pin the selected result.
      if (!current.cancelled && complete && job.draft && this.next && !this.next.draft && sameRequest(job, this.next)) {
        job = this.next
        this.next = undefined
      }
      if (this.controller.signal.aborted || current.cancelled || (this.next && !this.next.draft)) {
        // A superseded reply can still report that the GPU session died.
        if (backend?.kind === 'cpu' && backend.reason === 'device' && last?.backend?.kind === 'webgpu') {
          this.trimFrames(0)
          this.last = undefined
        }
        original?.close()
        edited.close()
        this.flush()
        return
      }
      const processed = canvasFor(edited, job.draft)
      const frame = { ...job, complete, backend, processed, original: neutral ? processed : original ? canvasFor(original) : last!.original }
      if (base && this.measurement) rememberLinearNoise(frame.original, this.measurement, decodeVariant(job.edit.develop))
      this.publish(frame)
      this.flush()
    }).catch((error) => {
      this.active = undefined
      if (lease && this.lease === lease) this.dropGpu()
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
    this.trimFrames()
    this.recent.gpu.update(effectBudget(memory, working, background).effects)
    if (!this.resident) return
    if (!memory || (background && (desktop?.limitDetail || desktop?.memoryProfile === 'compact')))
      return this.resident.trim()
    // A short reservation already has priority over nearby photos. Keep
    // the current sensor available to lend to that job if it still fits.
    const live = { ...memory, availableGiB: memory.availableGiB - working / 1024 ** 3 }
    if (!budgetFromSample(this.photo, live).cache && (background || !working || live.availableGiB < 1.75))
      this.resident.trim()
  }
  dispose(recent?: RecentPhotos<Parked>) {
    if (this.controller.signal.aborted) return
    this.controller.abort()
    if (this.recent.gpu.preview === this.allowance) this.recent.gpu.preview = undefined
    if (this.lease && this.fail) this.worker?.postMessage({ cancel: true } satisfies PreviewJob)
    this.dropGpu()
    this.fail?.(this.controller.signal.reason)
    const source = this.resident?.release()
    this.resident = undefined
    this.trimFrames(0)
    this.account(0)
    this.releaseProxy?.()
    this.releaseNoise?.()
    const { worker, last, revision, measurement, edge } = this
    if (this.pending) {
      if (recent) recent.store(this.key, this.pending, this.pending.display?.bytes ?? 0)
      else this.pending.display?.proxy.cancel?.()
      this.pending = undefined
    } else if (recent && revision) {
      const entry: Parked = { source, revision }
      let displayBytes = 0
      if ((this.paused || worker) && measurement && this.ready) {
        const proxy = this.paused ? { ready: Promise.resolve(this.paused) } : park(worker!, !!this.fail)
        // Even before the first committed display we can reuse the decoded
        // pixels. flush() validates the edit before publishing a saved frame.
        const frame = last?.draft ? undefined : last
        const canvases = frame ? [...new Set([frame.original, frame.processed])].reduce((n, c) => n + c.width * c.height * 4, 0) : 0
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
