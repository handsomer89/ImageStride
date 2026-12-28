// A cancelled file read or worker render can finish after a photo switch.
// Serialize even across Viewer remounts, and free any late result immediately.
export class InspectionQueue {
  private tail = Promise.resolve()

  run<T>(signal: AbortSignal, task: () => Promise<T>, release: (value: T) => void) {
    const result = this.tail.then(async () => {
      signal.throwIfAborted()
      const value = await task()
      if (signal.aborted) {
        release(value)
        signal.throwIfAborted()
      }
      return value
    })
    this.tail = result.then(
      () => {},
      () => {},
    )
    return result
  }
}

export function clearFrame(frame: Pick<HTMLCanvasElement, 'width' | 'height'>) {
  frame.width = frame.height = 0
}

// Owned by one inspection request, so changing photo, source, edit or
// resolution disposes every frame. Never mosaic or resample prior windows.
type Rect = { x: number; y: number; w: number; h: number }
export class RecentRegions<T extends { width: number; height: number }> {
  private entries: { area: Rect; frame: T; bytes: number }[] = []
  private limit: number
  private release: (frame: T) => void
  constructor(limit: number, release: (frame: T) => void) {
    this.limit = limit
    this.release = release
  }
  store(area: Rect, frame: T) {
    const bytes = frame.width * frame.height * 4
    if (bytes > this.limit || bytes <= 0) return this.release(frame)
    this.entries.unshift({ area, frame, bytes })
    let total = 0
    const end = this.entries.findIndex((item, i) => i >= 2 || (total += item.bytes) > this.limit)
    if (end >= 0) this.entries.splice(end).forEach(({ frame }) => this.release(frame))
  }
  take({ x, y, w, h }: Rect) {
    const index = this.entries.findIndex(({ area }) => area.x === x && area.y === y && area.w === w && area.h === h)
    if (index >= 0) return this.entries.splice(index, 1)[0].frame
  }
  clear() {
    this.entries.splice(0).forEach(({ frame }) => this.release(frame))
  }
}
