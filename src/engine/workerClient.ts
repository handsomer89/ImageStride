import { nativeWindow } from './nativeWindow'
import WorkerClass from './exportWorker?worker&inline'
import type { Crop, Edit, Photo } from '../core/model'
import { hardwareEnabled, renderPixels } from './pipeline'
import { desktop } from '../platform/desktop'
import { loadBackgroundMaster, withBackgroundMaster } from './masks/backgroundMaster'

type Automatic = { file?: Blob | ImageBitmap; untouched: boolean; fitEdge?: number } & (
  { region: Crop; patch: ReturnType<typeof nativeWindow> } | { region?: undefined }
)
type Background = Automatic & { backgroundPng?: Blob }
type Result = ImageData | ImageBitmap
type Slot = { worker?: Worker; coolDown?: number; available: Promise<void> }
const output: Slot = { available: Promise.resolve() }
const looks: Slot = { available: Promise.resolve() }
export const exportStats = { gpu: 0, total: 0 }

// Background exports, detail previews and generation share one renderer. Never
// replace a live response handler or read a second full raster while it is busy.
export function renderExport(canvas: HTMLCanvasElement, edit: Edit, signal?: AbortSignal): Promise<ImageData>
export function renderExport(
  canvas: HTMLCanvasElement,
  edit: Edit,
  signal: AbortSignal | undefined,
  automatic?: Automatic,
): Promise<Result>
export async function renderExport(
  canvas: HTMLCanvasElement,
  edit: Edit,
  signal?: AbortSignal,
  automatic?: Automatic,
) {
  if (!automatic) return enqueue(output, canvas, edit, signal)
  // Never hold up an export while a speculative background master loads.
  const backgroundPng = await loadBackgroundMaster(edit.background, desktop?.loadLayerMaster)
  return enqueue(output, canvas, edit, signal, { ...automatic, backgroundPng })
}

// This slot never handles unrelated requests. Its worker holds the one
// decoded original until the active view is abandoned or preempted.
export function windowRenderer(photo: Photo, file: Blob | ImageBitmap, signal: AbortSignal) {
  signal.throwIfAborted()
  const slot: Slot = { available: Promise.resolve() }
  signal.addEventListener('abort', () => slot.worker?.terminate(), { once: true })
  let initial: typeof file | undefined = file
  return async (region: Crop, edit = photo.edit) => {
    const patch = nativeWindow({ ...photo, edit }, region)
    const input = { file: initial, region, patch, untouched: false }
    initial = undefined
    const result = await renderOne(slot, photo, edit, signal, input)
    if (!('close' in result)) throw Error('无法读取高清区域')
    return result
  }
}

// Only a preview-sized frame enters this queue. Keeping one short-lived
// worker separate lets a preset finish (or be cancelled) during a 45 MP export.
export function renderLook(input: ImageData, edit: Edit, signal: AbortSignal) {
  return enqueue(looks, input, edit, signal)
}

function enqueue(slot: Slot, source: ImageData, edit: Edit, signal: AbortSignal): Promise<ImageData>
function enqueue(
  slot: Slot,
  source: HTMLCanvasElement,
  edit: Edit,
  signal?: AbortSignal,
  automatic?: Background,
): Promise<Result>
function enqueue(
  slot: Slot,
  source: HTMLCanvasElement | ImageData,
  edit: Edit,
  signal?: AbortSignal,
  automatic?: Background,
): Promise<Result> {
  if (signal?.aborted) return Promise.reject(signal.reason)
  const result = slot.available.then(() => renderOne(slot, source, edit, signal, automatic))
  // Leave neither a failed promise nor the last full image attached to the tail.
  slot.available = result.then(
    () => undefined,
    () => undefined,
  )
  if (!signal) return result
  // Release a queued source immediately on cancellation. Its turn will skip
  // before touching the worker, so the job in front is never interrupted.
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
    result.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
  })
}

async function renderOne(
  slot: Slot,
  source: HTMLCanvasElement | ImageData | Photo,
  edit: Edit,
  signal?: AbortSignal,
  automatic?: Background,
): Promise<Result> {
  signal?.throwIfAborted()
  const preview = 'data' in source
  const backgroundPng = automatic || preview
    ? automatic?.backgroundPng
    : await loadBackgroundMaster(edit.background, desktop?.loadLayerMaster)
  signal?.throwIfAborted()
  const pixels = () => {
    if (preview) return source
    if (!('getContext' in source)) throw Error('无法读取高清区域')
    return source.getContext('2d')!.getImageData(0, 0, source.width, source.height)
  }
  window.clearTimeout(slot.coolDown)
  let abort: (() => void) | undefined
  let timeout: number | undefined
  try {
    const target = (slot.worker ??= new WorkerClass())
    const input = automatic?.region
      ? { file: automatic.file, width: source.width, height: source.height, region: automatic.region, patch: automatic.patch }
      : automatic?.file
        ? { file: automatic.file, width: source.width, height: source.height, untouched: automatic.untouched }
        : pixels()
    // Clone the immutable bitmap only when this job reaches the head of
    // the queue. The worker owns the snapshot and may close it on cancel.
    const borrowed = 'file' in input && input.file && !(input.file instanceof Blob)
      ? await createImageBitmap(input.file) : undefined
    if (borrowed && signal?.aborted) borrowed.close()
    const result = await new Promise<Result>((resolve, reject) => {
      signal?.throwIfAborted()
      abort = () => reject(signal?.reason)
      signal?.addEventListener('abort', abort, { once: true })
      timeout = window.setTimeout(
        () => reject(new DOMException('本机渲染超时，请重试', 'TimeoutError')),
        300000,
      )
      target.onerror = (e) => {
        e.preventDefault()
        reject(new Error(e.message))
      }
      target.onmessageerror = () => reject(new Error('导出进程通信中断'))
      target.onmessage = ({ data }) => {
        if (signal?.aborted) return data.image?.close?.()
        if (data.error) return reject(new Error(data.error))
        if (!preview && !automatic && data.accelerated) exportStats.gpu++
        resolve(data.image)
      }
      // Scene artwork is rendered after cropping. Don't send every embedded
      // preview into the pixel pipeline on large multi-layer documents.
      target.postMessage(
        {
          input: borrowed ? { ...input, file: borrowed } : input,
          edit: edit.layers?.length ? { ...edit, layers: undefined } : edit,
          preview,
          automatic: !!automatic,
          fitEdge: automatic?.fitEdge,
          backgroundPng,
          hardware: hardwareEnabled(),
        },
        // Structured-clone the preview. Its source still belongs to usePhoto,
        // including when the next click cancels this worker mid-render.
        borrowed ? [borrowed] : preview || !('data' in input) ? [] : [input.data.buffer],
      )
    })
    if (signal?.aborted && 'close' in result) result.close()
    signal?.throwIfAborted()
    return result
  } catch (error) {
    slot.worker?.terminate()
    slot.worker = undefined
    // A cancelled inspection must not start a second, synchronous full-frame
    // pass on the UI thread. Retain the renderer fallback for worker failures.
    signal?.throwIfAborted()
    // A background preview must never retry a full pass on the UI thread.
    if (automatic || (error instanceof DOMException && error.name === 'TimeoutError')) throw error
    if (preview) return renderPixels(source, edit)
    return withBackgroundMaster(edit.background, backgroundPng, () => {
      signal?.throwIfAborted()
      return renderPixels(pixels(), edit)
    })
  } finally {
    if (abort) signal?.removeEventListener('abort', abort)
    window.clearTimeout(timeout)
    if (!preview && !automatic) exportStats.total++
    const worker = slot.worker
    if (worker) {
      worker.onmessage = null
      worker.onerror = null
      worker.onmessageerror = null
      if (!automatic?.region) slot.coolDown = window.setTimeout(
        () => {
          worker.terminate()
          if (slot.worker === worker) slot.worker = undefined
        },
        preview ? 8000 : 30000,
      )
    }
  }
}
