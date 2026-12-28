import { blank, type Photo } from '../core/model.ts'
import { sameEdit } from '../core/equality.ts'

// Automatic detail is disposable. Reserve before reading a file, not just
// before sending pixels to the worker. A foreground read can also originate
// outside the export dialog (noise review, generation or a detail preview).
export class FullSizeJobs {
  private foreground = 0
  private preview?: AbortController

  reserve(controller: AbortController) {
    if (this.foreground || this.preview || controller.signal.aborted) return false
    this.preview = controller
    controller.signal.addEventListener('abort', () => {
      this.preview = undefined
    }, { once: true })
    return true
  }

  automatic(signal?: AbortSignal) {
    return !!signal && signal === this.preview?.signal
  }

  async run<T>(signal: AbortSignal | undefined, task: () => Promise<T>) {
    signal?.throwIfAborted()
    if (this.automatic(signal)) return task()
    this.foreground++
    try {
      this.preview?.abort()
      return await task()
    } finally {
      this.foreground--
    }
  }
}

export const fullSize = new FullSizeJobs()

const untouched = blank()
// Fail closed for new edit fields, RAW variants, transforms and any layers.
// A pristine, oriented decode can be displayed directly with no RGBA readback.
export function directPreview(photo: Photo) {
  return photo.sample === undefined && sameEdit(photo.edit, untouched)
}
