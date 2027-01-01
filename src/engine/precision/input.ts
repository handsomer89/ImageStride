import { decodePhoto } from './decode'
import { effectBudget, precisionBytes } from '../previewMemory'
import { rasters } from '../rasterBudget'
import type { Crop, Photo } from '../../core/model.ts'
import { fromRawFrame, type RawLinearFrame, type PrecisionSource } from './surface.ts'
import { blank } from '../../core/model'
import { sameEdit } from '../../core/equality'
import { maxLinearBytes } from '../../../desktop/raw/linear-limit.mjs'
import { thumbnailChannel } from './color'
import { desktop } from '../../platform/desktop'
import { loadFile } from '../../platform/storage'
import { decodeVariant } from '../develop/settings'
import { fullSize } from '../fullSize'
import { precisionBudget } from './policy'
import { previewInput } from './previewInput'
import { DetailNoise, fitsDetailNoise } from './detailNoise'
import type { WorkspaceHistory } from './workspace'

// The rest of the engine sees one transferable RGB16 source. Only the
// decoder knows whether it came from a camera or a display-referred file.
async function readSource(photo: Photo, signal: AbortSignal) {
  if (photo.raw) return rawSource(photo, signal)
  const revision = await revisionOf(photo, signal)
  const file = await loadFile(photo.id, 0, false, signal)
  signal.throwIfAborted()
  const source = await decodePhoto(file, photo, signal)
  if (revision !== await revisionOf(photo, signal)) throw Error('原片已变化')
  return { source, revision }
}

async function rawSource(photo: Photo, signal: AbortSignal, index = false) {
  const { fbdd = 0, recover = false } = photo.edit.develop ?? {}
  const response = await fetch('/linear/' + encodeURIComponent(photo.id) +
    '?fbdd=' + fbdd + (recover ? '&recover=1' : ''), { signal })
  if (!response.ok) throw Error('无法读取 16 位 RAW，请检查原片或使用普通导出')
  const info = JSON.parse(response.headers.get('X-ImageStride-Frame') ?? 'null')
  if (!info || (!index && (info.width !== photo.width || info.height !== photo.height)) ||
    info.variant?.fbdd !== fbdd || info.variant.recover !== recover)
    throw Error('RAW 线性数据与请求不符')
  const source: RawLinearFrame = { ...info, data: await response.arrayBuffer() }
  return { source, revision: response.headers.get('X-ImageStride-Revision') ?? undefined }
}

export async function budgetFor(photo: Photo) {
  const memory = await desktop?.previewMemory?.().catch(() => undefined)
  return budgetFromSample(photo, memory)
}

export function budgetFromSample(photo: Photo, memory?: import('../analysisSize').Memory) {
  // Also called by the active workspace's pressure check while viewing
  // the same photo. Drop the optional model pass before its sensor.
  if (current && !fitsDetailNoise(memory, photo.width * photo.height * 6) && current.key === sourceKey(photo))
    current.noise.clear()
  return { memory, ...precisionBudget(photo.width * photo.height, memory, desktop?.compact ?? true, desktop?.memoryProfile === 'auto') }
}

export async function withPrecisionBudget<T>(
  photo: Photo, signal: AbortSignal, task: (budget: Awaited<ReturnType<typeof budgetFor>>) => Promise<T>, priority = false,
) {
  const budget = await budgetFor(photo)
  return rasters.run(precisionBytes(photo.width * photo.height), budget.allowed ? budget.memory : undefined, signal, async waited => {
    const live = waited ? await budgetFor(photo) : budget
    signal.throwIfAborted()
    if (!live.allowed) throw Error('可用内存不足')
    return task(live)
  }, priority, fullSize.automatic(signal))
}

export function sourceKey(photo: Photo) {
  return JSON.stringify([photo.id, photo.width, photo.height, photo.precisionSource, photo.raw ? decodeVariant(photo.edit.develop) : null])
}

type Resident = { key: string; revision: string; source?: PrecisionSource }
let current: (Resident & { unpin?: () => void; noise: DetailNoise }) | undefined

let recent: (Pick<WorkspaceHistory, 'peek' | 'borrow'> & Partial<Pick<WorkspaceHistory, 'gpu' | 'initialEffects'>>) | undefined
export function outputGpu(memory: import('../analysisSize').Memory | undefined, bytes: number, revoke: () => void, screen = 0) {
  if (!recent?.gpu) return desktop?.previewMemory && effectBudget(memory, 0, false).effects < bytes
    ? 'memory' as const : undefined
  recent.initialEffects?.(memory)
  // The optional display must never deny a tiled grade its smaller lease.
  if (screen && !recent.gpu.blocked(bytes + screen)) bytes += screen
  return recent.gpu.request(bytes, revoke)
}
export function bindExportHistory(history: NonNullable<typeof recent>) {
  recent = history
  return () => { if (recent === history) recent = undefined }
}

// A scheduling hint only. The actual loan rechecks identity and revision
// after foreground admission, which can itself evict parked originals.
export function exportResidentRevision(photo: Photo): string | undefined {
  const key = sourceKey(photo)
  const entry = current?.key === key ? current : recent?.peek(key)
  return entry?.source?.data.byteLength === photo.width * photo.height * 6 ? entry.revision : undefined
}

export async function revisionOf(photo: Photo, signal: AbortSignal) {
  if (!desktop) return photo.id // Browser imports store an immutable Blob under a fresh UUID.
  const response = await fetch('/linear-revision/' + encodeURIComponent(photo.id), { signal, cache: 'no-store' })
  if (!response.ok) throw Error('无法读取或处理高精度原片')
  return response.text()
}

// Only return a loan to the workspace and reservation that issued it.
export function rememberSource(photo: Photo, source: PrecisionSource | undefined, revision: string) {
  current?.noise.dispose()
  const bytes = photo.width * photo.height * 6
  const entry = { key: sourceKey(photo), source, revision, noise: new DetailNoise(),
    unpin: source ? rasters.retain(bytes) : undefined }
  current = entry
  function trim() {
    entry.noise.dispose()
    entry.unpin?.()
    entry.unpin = undefined
    entry.source = undefined
  }
  function release() {
    const saved = current === entry ? entry.source : undefined
    if (current === entry) current = undefined
    trim()
    return saved
  }
  return { trim, release, borrow: () => borrowSensor(entry, bytes) }
}

// Only an explicit foreground request can take ownership of the source.
function borrowSensor(entry: NonNullable<typeof current>, bytes: number) {
  const { source } = entry
  if (current !== entry || !entry.unpin || source?.data.byteLength !== bytes) return
  entry.source = undefined
  return { source, bytes, restore: receive(entry, bytes) }
}

function receive(entry: NonNullable<typeof current>, bytes: number) {
  const pin = entry.unpin!
  return (frame?: PrecisionSource) => {
    if (entry !== current || entry.unpin !== pin || entry.source) return
    if (frame?.data.byteLength === bytes) entry.source = frame
    else {
      entry.unpin = undefined
      pin()
    }
  }
}

// A serial reader can transfer the same unedited RGB16 rectangle back and
// forth. Keep only one patch, bound to the current source and revision.
export class WindowInput {
  private last?: { owner: WeakRef<Resident>; area: Crop; frame: PrecisionSource; release: () => void }
  clear() {
    this.last?.release()
    this.last = undefined
  }
  take(owner: Resident, area: Crop) {
    const last = this.last
    this.clear()
    if (last?.owner.deref() === owner && sameEdit(area, last.area)) return last.frame
  }
  keep(owner: Resident, area: Crop, frame: PrecisionSource) {
    this.clear()
    this.last = { owner: new WeakRef(owner), area, frame, release: rasters.retain(frame.data.byteLength) }
  }
}

type ReadOptions = { reuse?: boolean; area?: Crop; region?: WindowInput; refill?: boolean; noiseKey?: string; output?: boolean }
export async function openInput(photo: Photo, signal: AbortSignal,
  { reuse = true, area, region, refill, noiseKey, output }: ReadOptions = {}): Promise<{
  source: PrecisionSource
  revision?: string
  restore?: (source?: PrecisionSource) => void
  denoised?: boolean
  saveNoise?: (pixels: Uint16Array) => void
}> {
  signal.throwIfAborted()
  const decode = () => readSource(photo, signal)
  const key = sourceKey(photo)
  if (!fullSize.automatic(signal) && incoming?.key === key && incoming.source) {
    const { source, revision } = incoming
    incoming = undefined
    if (revision === await revisionOf(photo, signal)) return { source, revision }
  }
  const entry = reuse ? current : undefined
  if (entry && key === entry.key) {
    const revision = await revisionOf(photo, signal)
    signal.throwIfAborted()
    if (entry === current && revision === entry.revision) {
      // A warm display can outlive the sensor. Refill only for an admitted
      // detail job, never on a cache hit at fit size or a speculative read.
      // An absent source with a live reservation is on loan, not evicted.
      if (!entry.source && !entry.unpin && refill) {
        const loaded = await decode()
        signal.throwIfAborted()
        if (current !== entry || loaded.revision !== revision) throw Error('原片已变化')
        if (entry.unpin) throw Error('当前资源不足')
        entry.source = loaded.source
        entry.unpin = rasters.retain(loaded.source.data.byteLength)
      }
      const source = entry.source
      if (!source) {
        if (fullSize.automatic(signal)) throw Error('当前资源不足')
        return decode()
      }
      if (fullSize.automatic(signal)) {
        const noise = noiseKey && !area ? entry.noise.request(noiseKey, source.data.byteLength, signal) : undefined
        if (!noise) entry.noise.clear()
        const copy = (area && region?.take(entry, area)) ??
          await previewInput(noise?.data ? { ...source, data: noise.data } : source, signal, area)
        if (entry !== current || entry.source !== source) throw Error('当前资源不足')
        const restore = area && region ? (frame?: PrecisionSource) => {
          if (frame && !signal.aborted && entry === current && entry.source === source) region.keep(entry, area, frame)
        } : undefined
        return { source: copy, restore, denoised: !!noise?.data, saveNoise: noise?.save }
      }
      return borrowSensor(entry, photo.width * photo.height * 6) ?? decode()
    }
    if (entry === current && revision !== entry.revision) {
      entry.noise.dispose()
      entry.unpin?.()
      entry.source = undefined
      current = undefined
    }
  }
  if (fullSize.automatic(signal)) throw Error('当前资源不足')
  if (output && reuse && recent) {
    const history = recent
    const parked = history.peek(key)
    if (parked?.source?.data.byteLength === photo.width * photo.height * 6) {
      const revision = await revisionOf(photo, signal)
      signal.throwIfAborted()
      if (history === recent && history.peek(key) === parked && parked.revision === revision) {
        const loan = history.borrow(key)
        if (loan) return loan
      }
    }
  }
  return decode()
}

// A cached inspection rectangle must belong to the same sensor revision
// as a fresh loan. Never keep the sensor ArrayBuffer alive via this closure.
export function residentRevision(photo: Photo) {
  const revision = current?.key === sourceKey(photo) ? current.revision : undefined
  return async (signal: AbortSignal) => !!revision && hasResident(photo) &&
    current?.revision === revision && revision === await revisionOf(photo, signal) &&
    current?.revision === revision && hasResident(photo)
}

export function hasResident(photo: Photo) {
  return !!current?.source && current.key === sourceKey(photo) &&
    current.source.data.byteLength === photo.width * photo.height * 6
}

// A speculative colour-only read would evict the previous native denoise
// in openInput. Leave that result available for a quick undo/redo instead.
export function canRefineColor(photo: Photo, allowLoan = false) {
  // An outstanding loan may schedule a retry, never a read or a restore.
  return !current?.noise.bytes && (hasResident(photo) ||
    (allowLoan && !!current?.unpin && !current.source && current.key === sourceKey(photo)))
}

// On cameras without a small index, use the linear decode itself to build
// the contact sheet. Only the first selected RAW may warm the workspace.
// Reserve against the maximum frame before its dimensions are known.
let incoming: Resident | undefined
export async function importLinear(id: string, name: string): Promise<Photo | undefined> {
  if (!desktop) return
  const memory = await desktop.previewMemory()
  if (!precisionBudget(maxLinearBytes / 6, memory, desktop.compact, desktop.memoryProfile === 'auto').allowed) return
  const photo: Photo = {
    id, name, width: 0, height: 0, raw: true, precisionSource: 'raw', thumb: '',
    edit: blank(), exported: false,
  }
  const { source, revision } = await rawSource(photo, new AbortController().signal, true)
  const { width, height, data } = fromRawFrame(source)
  if (!revision) return
  const scale = Math.min(1, 340 / Math.max(width, height))
  const canvas = document.createElement('canvas')
  const w = canvas.width = Math.max(1, Math.round(width * scale))
  const h = canvas.height = Math.max(1, Math.round(height * scale))
  const ctx = canvas.getContext('2d')!
  const pixels = ctx.createImageData(w, h)
  // This small JPEG is only for the strip. No full bitmap readback.
  for (let y = 0, p = 0; y < h; y++) {
    const row = Math.floor((y + 0.5) * height / h) * width
    for (let x = 0; x < w; x++) {
      const i = 3 * (row + Math.floor((x + 0.5) * width / w))
      for (let c = 0; c < 3; c++) pixels.data[p++] = thumbnailChannel(data[i + c])
      pixels.data[p++] = 255
    }
  }
  ctx.putImageData(pixels, 0, 0)
  photo.width = width
  photo.height = height
  photo.camera = await desktop.cameraInfo(id)
  photo.thumb = canvas.toDataURL('image/jpeg', 0.88)
  const key = sourceKey(photo)
  incoming = { key, source, revision }
  // Capture only the key, never a closure over a discarded frame.
  expireImport(key)
  return photo
}
function expireImport(key: string) {
  window.setTimeout(() => { if (incoming?.key === key) incoming = undefined }, 10_000)
}
