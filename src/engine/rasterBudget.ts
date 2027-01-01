import type { Memory } from './analysisSize.ts'

const GiB = 1024 ** 3
export function rasterLimit(memory?: Memory) {
  return memory ? Math.max(0, Math.min(memory.ramGiB / 2, memory.availableGiB - 2)) * GiB : 0
}
type Request = {
  bytes: number
  limit: number
  priority: boolean
  start: () => void
}

// This controls overlap, not output dimensions. Single jobs still pass the
// existing per-route safety gates. Never acquire a second slot from a tile,
// model callback, encode or a nested render pass.
export class RasterBudget {
  private active = 0
  private parked = 0
  private queue: Request[] = []

  // Optional reads must not compete with a running or queued raster.
  spare(memory?: Memory) {
    return this.active || this.queue.length ? 0 : Math.max(0, rasterLimit(memory) - this.parked)
  }

  retain(bytes: number) {
    this.parked += bytes
    return () => {
      this.parked -= bytes
      bytes = 0
      this.pump()
    }
  }
  private pump() {
    while (this.queue.length) {
      const request = this.queue[0]
      if (this.active && this.active + this.parked + request.bytes > request.limit) return
      this.queue.shift()
      this.active += request.bytes
      request.start()
    }
  }

  async run<T>(
    bytes: number, memory: Memory | undefined, signal: AbortSignal | undefined,
    task: (waited: boolean) => Promise<T>, priority = false, speculative = false,
  ) {
    signal?.throwIfAborted()
    if (!(bytes > 32 * 1024 ** 2)) return task(false)
    // The live OS sample also covers native decoders, canvas backing stores
    // and allocations outside the JS heap. Keep 2 GiB for the rest of the app.
    const limit = rasterLimit(memory)
    const wait = this.active > 0 && (this.queue.length > 0 || this.active + this.parked + bytes > limit)
    if (wait) {
      if (speculative) throw Error('当前资源不足')
      await new Promise<void>((resolve, reject) => {
        const start = () => {
          signal?.removeEventListener('abort', abort)
          resolve()
        }
        const request = { bytes, limit, priority, start }
        const abort = () => {
          const index = this.queue.indexOf(request)
          if (index < 0) return
          this.queue.splice(index, 1)
          reject(signal?.reason)
          this.pump()
        }
        signal?.addEventListener('abort', abort, { once: true })
        const index = priority ? this.queue.findIndex(item => !item.priority) : -1
        this.queue.splice(index < 0 ? this.queue.length : index, 0, request)
        this.pump()
      })
    } else this.active += bytes
    try {
      signal?.throwIfAborted()
      return await task(wait)
    } finally {
      this.active -= bytes
      this.pump()
    }
  }
}

export const rasters = new RasterBudget()
