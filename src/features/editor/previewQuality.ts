import type { Photo } from '../../core/model.ts'
import type { Memory } from '../../engine/analysisSize.ts'
import { previewHeadroom } from '../../engine/previewMemory.ts'
import { directPreview } from '../../engine/fullSize.ts'
import { canComposite } from '../../engine/generation/geometry.ts'
import { pointwise } from '../../engine/pointwise.ts'
import type { PixelWindow } from './pixelWindow.ts'

export { pointwise }

type Size = { width: number; height: number }
type Device = {
  compact: boolean
  limitDetail?: boolean
  memoryProfile?: 'auto' | 'standard' | 'compact'
  previewMemory: () => Promise<Memory>
}

// imageWidth/Height already include the actual display DPR and the crop.
// Require a little extra detail to enter, and keep a warm frame near 1:1.
export function needsDetail(ratio: number, active: boolean) {
  return ratio > (active ? 0.95 : 1.06)
}

// The entire display is sampled from one native-pixel rectangle. Overscan
// allows small pans and zoom changes without another worker round trip.
export function detailRegion(view: PixelWindow, { width, height }: Size, pad = 320) {
  const sx = width / view.imageWidth, sy = height / view.imageHeight
  const x = Math.max(0, Math.floor(view.x * sx) - pad)
  const y = Math.max(0, Math.floor(view.y * sy) - pad)
  const w = Math.min(width, Math.ceil((view.x + view.w) * sx) + pad) - x
  const h = Math.min(height, Math.ceil((view.y + view.h) * sy) + pad) - y
  return { x, y, w, h }
}

export function usefulRegion(photo: Photo, view: PixelWindow, linear = false) {
  const pixels = photo.width * photo.height
  if (pixels < 6_000_000 || (!linear && directPreview(photo)) || !pointwise(photo)) return
  const area = detailRegion(view, photo)
  // Match the export GPU threshold, even for a narrow window. A large
  // viewport is cheaper to serve from a single complete edited frame.
  const size = area.w * area.h
  if (size >= 100_000 && size <= 8_000_000 && size < pixels / 2) return area
}

export function limitsDetail(device?: Device) {
  return device?.limitDetail || (device?.compact && device.memoryProfile !== 'auto')
}

export async function previewPlan(
  photo: Size & Partial<Pick<Photo, 'edit' | 'sample'>>,
  device: Device | undefined,
  browserGiB?: number,
  regionPixels?: number,
): Promise<'full' | 'region' | false> {
  const bg = photo.edit?.background
  const master = bg?.mode === 'image' ? bg.image?.master : undefined
  let pixels = Math.max(photo.width * photo.height, master ? master.width * master.height : 0)
  for (const layer of photo.edit?.layers ?? []) {
    if (layer.visible && layer.opacity && layer.master)
      pixels = Math.max(pixels, layer.master.width * layer.master.height)
  }
  if (limitsDetail(device) || !canComposite(photo) || pixels > 48_000_000 || !(pixels > 0)) return false
  const input = photo.edit && { edit: photo.edit, sample: photo.sample }
  const area = regionPixels && input && pointwise(input) ? regionPixels : 0
  if (regionPixels !== undefined && (!Number.isSafeInteger(regionPixels) || regionPixels <= 0 ||
      regionPixels > 8_000_000 || regionPixels >= pixels / 2)) return false
  if (!device) return pixels <= (browserGiB && browserGiB < 8 ? 12_000_000 : 25_000_000) && (area ? 'region' : 'full')
  const memory = await device.previewMemory()
  const { ramGiB } = memory
  if (ramGiB < 8 || (ramGiB < 14 && pixels > 12_000_000) || (device.compact && pixels > 25_000_000))
    return false

  // Charge a whole decode at the RGB16 pipeline's 48 bytes/pixel even
  // when displaying a small crop. Include viewport copies and 256 MiB for
  // worker/driver allocations in addition to the shared system reserve.
  const sensor = pixels * 48
  const headroom = previewHeadroom(memory, sensor + area * 32 + 256 * 1024 ** 2)
  if (!headroom) return false
  if (area || (input && directPreview(input))) {
    // Large sensors can overlap another full transfer. Optionally fill
    // the rest after the tile only with space for a complete composite
    // plus 512 MiB for overlapping display and worker allocations.
    if (pixels > 25_000_000 && headroom < sensor) return false
    if (!area) return 'full'
    return !device.compact && ramGiB >= 24 && headroom >= 2 * sensor + 512 * 1024 ** 2 ? 'full' : 'region'
  }
  // Full composites can hold the source, intermediate surfaces and output
  // concurrently. Charge an additional working set for models and masters.
  const heavy = photo.edit?.develop?.neural || photo.edit?.lens?.enabled || master ||
    photo.edit?.layers?.some(l => l.visible && l.opacity && l.master)
  if (ramGiB < 24 && (pixels > 25_000_000 || (pixels > 12_000_000 && (heavy || !input)))) return false
  return headroom >= sensor * (heavy ? 3 : 2) && 'full'
}

export async function fitsPreview(...args: Parameters<typeof previewPlan>) {
  return !!await previewPlan(...args)
}
