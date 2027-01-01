import type { Memory } from '../engine/analysisSize'
import { fullSize } from '../engine/fullSize'
import { memoryMonitor } from '../engine/previewMemory'
import { desktop } from '../platform/desktop'

export const monitor = desktop?.previewMemory && memoryMonitor(desktop.previewMemory)

// Ignore the cached sample delivered on subscription. A real recovery
// triggers one fresh admission, without per-view memory polls or timers.
export function onPreviewRoom(ready: (memory: Memory) => boolean | Promise<boolean>, resume: () => void) {
  let stop: (() => void) | undefined
  const cancel = () => { stop?.(); stop = undefined }
  stop = monitor?.(async (memory, working, background) => {
    const subscription = stop
    if (!subscription || !memory || working || background || !fullSize.available() ||
        document.hidden || document.querySelector('dialog[open]')) return
    if (await ready(memory) && stop === subscription) {
      cancel()
      resume()
    }
  })
  return cancel
}
