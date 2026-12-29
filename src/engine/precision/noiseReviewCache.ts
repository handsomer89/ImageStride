import { decodeVariant, denoiseKey, developKeys, type DevelopSettings } from '../develop/settings.ts'
import type { PixelRect } from '../../platform/modelTypes.ts'

// Scoped to one oriented source and one fixed inference grid. A left-side
// comparison does not change the right proof. Neither side's grading or
// classic filters change the upstream model input.
export function reviewKeys(
  area: string, v: DevelopSettings, classic: boolean, iso: number | undefined,
  hardware: boolean, adapter: string, margin = 0,
) {
  const region = area + ';' + margin
  const model = denoiseKey({ develop: v }, hardware, adapter)
  const inference = model ? JSON.stringify([region, decodeVariant(v), model]) : ''
  const grade = [region, !!v.recover, v.profile?.kind, v.profile?.amount]
  const detail = [...grade, hardware, v.blotches, v.brightDetail,
    ...developKeys.filter(k => k !== 'neural').map(k => v[k])]
  const right = JSON.stringify([detail, inference])
  const left = JSON.stringify(classic ? [detail, iso] : grade)
  const original = JSON.stringify([region, !!v.recover])
  // Only the already displayed baseline is independent of the filter halo.
  // Reusing pixel buffers still requires the exact padded region above.
  const baseline = classic ? left : JSON.stringify([area, !!v.recover, v.profile?.kind, v.profile?.amount])
  return { inference, right, left, original, baseline }
}

// A draft may be replaced while awaiting the same inference. Only changes
// to that inference (or closing the dialog) cancel it. Never retain failures.
export class ReviewInference<T> {
  private active?: { key: string; controller: AbortController; result: Promise<T> }

  keep(key?: string) {
    if (!this.active || this.active.key === key) return
    this.active.controller.abort()
    this.active = undefined
  }

  has(key: string) {
    return this.active?.key === key
  }

  run(key: string, start: (signal: AbortSignal) => Promise<T>) {
    this.keep(key)
    if (this.active) return this.active.result
    const controller = new AbortController()
    const result = start(controller.signal).then(value => {
      controller.signal.throwIfAborted()
      return value
    }).catch(error => {
      if (this.active?.controller === controller) this.keep()
      throw error
    })
    this.active = { key, controller, result }
    return result
  }
}

// Native pixels only. A small central patch gives feedback while the exact
// selection is pending. Avoid a second pass for small or narrow selections.
export function reviewCenter(box: PixelRect) {
  const w = 256, h = 192
  if (box.w < w || box.h < h || box.w * box.h < 4 * w * h) return
  return { x: box.x + Math.floor((box.w - w) / 2), y: box.y + Math.floor((box.h - h) / 2), w, h }
}
