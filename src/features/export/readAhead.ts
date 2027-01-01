import type { DesktopBridge } from '../../platform/desktop'
import { fullSize } from '../../engine/fullSize.ts'
import { rasters } from '../../engine/rasterBudget.ts'
import type { Memory } from '../../engine/analysisSize.ts'
import { effectBudget, type memoryMonitor } from '../../engine/previewMemory.ts'
import type { exportResidentRevision } from '../../engine/precision/input'
import { precisionPhoto } from '../../engine/precision/policy.ts'
import { usesPrecisionInput, type OutputRequest } from './encodeOutput.ts'

// Keep rendering and publication serial. Only the next compressed file can
// overlap a write, and only until a foreground request needs this slot.
export function exportReadAhead(
  send: NonNullable<DesktopBridge['prepareExport']>,
  monitor: ReturnType<typeof memoryMonitor>,
  signal: AbortSignal,
  resident: typeof exportResidentRevision,
) {
  let memory: Memory | undefined
  let slot: { controller: AbortController; release: () => void; needed: number; limit: number } | undefined
  // A bridge failure is only a missed optimization. Never abandon the
  // write in progress, or turn an optional read into a delivery error.
  async function notify(id: string | null, limit: number) {
    await send(id, limit)
  }

  // From here the ordinary export read owns the request. Its own fullSize.run
  // must not preempt the very file it is about to consume.
  function claim() {
    if (!slot) return
    slot.controller.signal.removeEventListener('abort', cancel)
    slot.controller.abort()
  }
  function consumed() {
    slot?.release()
    slot = undefined
  }
  function cancel() {
    if (!slot) return
    claim()
    consumed()
    void notify(null, 0).catch(() => {})
  }
  signal.addEventListener('abort', cancel, { once: true })
  const stop = monitor((sample, working, background) => {
    memory = background || working ? undefined : sample
    if (slot && !slot.controller.signal.aborted &&
        (rasters.spare(memory) < slot.needed || effectBudget(memory, slot.needed, false).effects < slot.limit)) cancel()
  })

  function prepare(next: OutputRequest, writing: number) {
    const { photo, detail, look } = next
    const available = rasters.spare(memory)
    if (slot || !available || signal.aborted || photo.raw || photo.sample !== undefined ||
        look || detail || photo.edit.develop?.neural) return
    // Residency can change after ranking. The actual read verifies the revision.
    if (resident(photo) && usesPrecisionInput(next)) return
    // Include the output Blob, its two possible 4 MiB read buffers and the
    // next renderer's ordinary / high-depth admission cost.
    const cost = writing + Math.min(writing, 8 * 1024 ** 2) +
      photo.width * photo.height * (next.precision || precisionPhoto(photo) ? 48 : 32)
    const limit = Math.floor(Math.min(64 * 1024 ** 2, available - cost, effectBudget(memory, cost, false).effects))
    if (!(limit > 0)) return
    const controller = new AbortController()
    if (!fullSize.prefetch(controller)) return
    slot = { controller, release: rasters.retain(limit), needed: cost, limit }
    controller.signal.addEventListener('abort', cancel, { once: true })
    void notify(photo.id, limit).catch(() => {
      if (slot?.controller === controller) cancel()
    })
  }

  function close() {
    stop()
    signal.removeEventListener('abort', cancel)
    cancel()
  }
  return { prepare, claim, consumed, cancel, close }
}
