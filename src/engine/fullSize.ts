import { blank, type Photo } from '../core/model.ts'
import { sameEdit } from '../core/equality.ts'
import { reservePreviewMemory } from './previewMemory.ts'

// Automatic detail is disposable. Reserve before reading a file, not just
// before sending pixels to the worker. A foreground read can also originate
// outside the export dialog (noise review, generation or a detail preview).
export class FullSizeJobs {
  private foreground = 0
  private listeners = new Set<() => void>()
  busy = () => this.foreground > 0
  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }
  private preview?: AbortController
  private neighbor?: AbortController

  prefetch(controller: AbortController) {
    if (this.foreground || this.preview || this.neighbor || controller.signal.aborted) return false
    this.neighbor = controller
    controller.signal.addEventListener('abort', () => {
      this.neighbor = undefined
    }, { once: true })
    return true
  }

  speculative(signal?: AbortSignal) {
    return this.automatic(signal) || (!!signal && signal === this.neighbor?.signal)
  }

  available = () => !this.foreground && !this.preview
  reserve(controller: AbortController) {
    if (!this.available() || controller.signal.aborted) return false
    this.neighbor?.abort()
    this.preview = controller
    controller.signal.addEventListener('abort', () => {
      if (this.preview === controller) this.preview = undefined
    }, { once: true })
    return true
  }

  // Hand off an already completed frame to explicit inspection. It now
  // has the same lifetime as a manually loaded frame.
  claim(controller: AbortController) {
    if (this.preview === controller) this.preview = undefined
  }

  automatic(signal?: AbortSignal) {
    return !!signal && signal === this.preview?.signal
  }

  async run<T>(signal: AbortSignal | undefined, task: () => Promise<T>, bytes = 512 * 1024 ** 2) {
    signal?.throwIfAborted()
    if (this.automatic(signal)) return task()
    const release = reservePreviewMemory(bytes)
    this.foreground++
    try {
      this.neighbor?.abort()
      this.preview?.abort()
      if (this.foreground === 1) this.listeners.forEach((fn) => fn())
      return await task()
    } finally {
      release()
      if (--this.foreground === 0) this.listeners.forEach((fn) => fn())
    }
  }
}

export const fullSize = new FullSizeJobs()

const untouched = blank()
// Fail closed for new edit fields, RAW variants, transforms and any layers.
// A pristine, oriented decode can be displayed directly with no RGBA readback.
export function directPreview(photo: Pick<Photo, 'edit' | 'sample'>) {
  return photo.sample === undefined && sameEdit(photo.edit, untouched)
}
