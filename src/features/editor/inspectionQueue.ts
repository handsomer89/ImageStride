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
