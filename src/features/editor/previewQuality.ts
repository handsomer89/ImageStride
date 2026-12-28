import type { Photo } from '../../core/model.ts'
import { originalPixelBudget, type Memory } from '../../engine/analysisSize.ts'
import { canComposite } from '../../engine/generation/geometry.ts'

type Size = { width: number; height: number }
type Device = { compact: boolean; previewMemory: () => Promise<Memory> }

// imageWidth/Height already include the actual display DPR and the crop.
// Require a little extra detail to enter, and keep a warm frame near 1:1.
export function needsDetail(ratio: number, active: boolean) {
  return ratio > (active ? 0.95 : 1.06)
}

export async function fitsPreview(
  photo: Size & Partial<Pick<Photo, 'edit'>>,
  device: Device | undefined,
  browserGiB?: number,
) {
  // Masters are decoded serially. A large active background or layer can
  // still exceed the budget, even on a relatively small photograph.
  const bg = photo.edit?.background
  const master = bg?.mode === 'image' ? bg.image?.master : undefined
  let pixels = Math.max(photo.width * photo.height, master ? master.width * master.height : 0)
  for (const layer of photo.edit?.layers ?? []) {
    if (layer.visible && layer.opacity && layer.master)
      pixels = Math.max(pixels, layer.master.width * layer.master.height)
  }
  if (device?.compact || !canComposite(photo) || pixels > 48_000_000 || !(pixels > 0)) return false
  // Browsers don't expose live free memory. Bound this path to one 24 MP
  // image, with a smaller ceiling on devices reporting limited RAM.
  if (!device) return pixels <= (browserGiB && browserGiB < 8 ? 12_000_000 : 25_000_000)
  return pixels <= originalPixelBudget(await device.previewMemory(), false)
}
