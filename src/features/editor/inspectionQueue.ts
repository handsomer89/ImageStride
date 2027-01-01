import type { Region } from '../../engine/nativeWindow.ts'
import { coversRegion } from './pixelWindow.ts'

// A cancelled file read or worker render can finish after a photo switch.
// Serialize even across Viewer remounts, and free any late result immediately.
export class InspectionQueue {
  private tail = Promise.resolve()

  run<T>(signal: AbortSignal, task: () => Promise<T>, release: (value: T) => void) {
    const result = this.tail.then(async () => {
      signal.throwIfAborted()
      const value = await task()
      if (signal.aborted) release(value)
      signal.throwIfAborted()
      return value
    })
    this.tail = result.then(() => {}, () => {})
    return result
  }
}

export function clearFrame(frame: Pick<HTMLCanvasElement, 'width' | 'height'>) {
  frame.width = frame.height = 0
}

// One reader and edit. Take a whole verified window with its real origin,
// even if the requested rectangle is smaller than the retained overscan.
export function recentRegions<T extends { width: number; height: number }>(limit: number, release: (frame: T) => void) {
  const entries: { region: Region; frame: T; bytes: number }[] = []
  const clear = () => entries.splice(0).forEach(({ frame }) => release(frame))
  return {
    clear,
    snapshot: () => entries.slice(),
    store(region: Region, frame: T) {
      const bytes = frame.width * frame.height * 4
      if (bytes > limit || bytes <= 0) return release(frame)
      if (entries.length && entries[0].bytes + bytes > limit) clear()
      else if (entries.length === 2) release(entries.pop()!.frame)
      entries.unshift({ region, frame, bytes })
    },
    take(request: Region) {
      const index = entries.findIndex(({ region }) => coversRegion(region, request))
      if (index >= 0) return entries.splice(index, 1)[0]
    },
  }
}
