import type { Memory } from '../analysisSize.ts'
import { fullSize } from '../fullSize.ts'
import { observePreviewPressure, previewHeadroom } from '../previewMemory.ts'
import { rasters } from '../rasterBudget.ts'

// Keep room for a normal precision job (48 bytes / pixel) in addition to
// the packed 6-byte result. Cache storage uses the RAW wire format.
export function fitsDetailNoise(memory: Memory | undefined, bytes: number) {
  return bytes > 0 && previewHeadroom(memory, bytes * 8) >= bytes &&
    new Uint8Array(Uint16Array.of(1).buffer)[0] === 1
}

// Owned by one selected, revision-checked sensor. A late worker response
// cannot repopulate it after a source change or a pressure notification.
export class DetailNoise {
  private held?: { key: string; data: ArrayBuffer; unpin: () => void }
  private generation = 0
  private blocked = false
  private stop?: () => void

  get bytes() { return this.held?.data.byteLength ?? 0 }

  clear() {
    this.generation++
    this.held?.unpin()
    this.held = undefined
  }

  dispose() {
    this.clear()
    this.stop?.()
    this.stop = undefined
  }

  request(key: string, bytes: number, signal: AbortSignal) {
    if (!this.stop) {
      const pressure = observePreviewPressure((working, background) => {
        this.blocked = background || working > 0
        if (this.blocked) this.clear()
      })
      const foreground = fullSize.subscribe(() => { if (fullSize.busy()) this.clear() })
      this.stop = () => { pressure(); foreground() }
    }
    if (this.blocked || fullSize.busy() || signal.aborted) return
    if (this.held?.key === key && this.bytes === bytes) return { data: this.held.data }
    this.clear()
    const generation = this.generation
    return { save: (pixels: Uint16Array) => {
      if (generation !== this.generation || signal.aborted || !(pixels instanceof Uint16Array) ||
        !(pixels.buffer instanceof ArrayBuffer) || pixels.byteLength !== bytes || pixels.buffer.byteLength !== bytes) return
      this.generation++
      this.held = { key, data: pixels.buffer, unpin: rasters.retain(pixels.buffer.byteLength) }
    } }
  }
}
