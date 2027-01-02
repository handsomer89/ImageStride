import type { Crop } from '../../core/model.ts'
import { sameEdit } from '../../core/equality.ts'
import type { PrecisionSource } from './surface.ts'
import { fullSize } from '../fullSize.ts'
import { observePreviewPressure } from '../previewMemory.ts'
import { rasters } from '../rasterBudget.ts'

type Key = string | unknown[] // AI model key or the inputs consumed before grading
// Owned by one selected, revision-checked sensor. A late worker response
// cannot repopulate it after a source change or a pressure notification.
export class PreparedPixels {
  private held?: { key: Key; area: Crop; frame: PrecisionSource; unpin: () => void }
  private generation = 0
  private blocked = false
  private stop?: () => void

  get denoised() { return typeof this.held?.key === 'string' }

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

  request(key: Key, area: Crop, signal: AbortSignal) {
    if (!this.stop) {
      const pressure = observePreviewPressure((working, background) => {
        this.blocked = background || working > 0
        if (this.blocked) this.clear()
      })
      const foreground = fullSize.subscribe(() => { if (fullSize.busy()) this.clear() })
      this.stop = () => { pressure(); foreground() }
    }
    if (this.blocked || fullSize.busy() || signal.aborted) return
    // A completed fit pass covers every zoom window. A smaller pass may
    // serve another view only if it includes all required filter margins.
    const held = this.held
    if (held && sameEdit(held.key, key)) {
      const x = area.x - held.area.x, y = area.y - held.area.y
      if (x >= 0 && y >= 0 && x + area.w <= held.area.w && y + area.h <= held.area.h)
        return { frame: held.frame, area: { ...area, x, y } }
    }
    this.clear()
    const generation = this.generation
    return { save: (frame: PrecisionSource) => {
      if (generation !== this.generation || signal.aborted || frame.width !== area.w || frame.height !== area.h ||
        !(frame.data instanceof ArrayBuffer) || frame.data.byteLength !== area.w * area.h * 6) return
      this.generation++
      this.held = { key, area, frame, unpin: rasters.retain(frame.data.byteLength) }
    } }
  }
}
