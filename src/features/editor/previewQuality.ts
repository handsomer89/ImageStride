import { blank, type Photo } from '../../core/model.ts'
import { sameEdit } from '../../core/equality.ts'
import { originalPixelBudget, type Memory } from '../../engine/analysisSize.ts'
import { directPreview } from '../../engine/fullSize.ts'
import { canComposite } from '../../engine/generation/geometry.ts'
import type { PixelWindow } from './pixelWindow.ts'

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

const empty = blank()
const channels = new Set([
  'exposure', 'temp', 'tint', 'contrast', 'highlights', 'shadows', 'whites', 'blacks', 'vibrance', 'saturation',
])

// Only independent per-pixel operations can change the working dimensions.
// Explicitly reject any new effect, geometry, RAW development or spatial pass.
export function pointwise(photo: Pick<Photo, 'edit' | 'sample'>) {
  const { values, ...rest } = photo.edit
  return photo.sample === undefined &&
    Object.entries(values).every(([key, v]) =>
      Object.hasOwn(empty.values, key) && (v === 0 || (channels.has(key) && Number.isFinite(v))),
    ) &&
    sameEdit({ ...rest, values: empty.values, manual: [], softExposure: true }, empty)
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

export async function fitsPreview(
  photo: Size & Partial<Pick<Photo, 'edit' | 'sample'>>,
  device: Device | undefined,
  browserGiB?: number,
  regionPixels?: number,
) {
  const bg = photo.edit?.background
  const master = bg?.mode === 'image' ? bg.image?.master : undefined
  let pixels = Math.max(photo.width * photo.height, master ? master.width * master.height : 0)
  for (const layer of photo.edit?.layers ?? []) {
    if (layer.visible && layer.opacity && layer.master)
      pixels = Math.max(pixels, layer.master.width * layer.master.height)
  }
  if (limitsDetail(device) || !canComposite(photo) || pixels > 48_000_000 || !(pixels > 0)) return false
  if (!device) return pixels <= (browserGiB && browserGiB < 8 ? 12_000_000 : 25_000_000)
  const memory = await device.previewMemory()
  const { ramGiB, availableGiB } = memory
  if (!(ramGiB >= 8 && availableGiB >= 4)) return false
  // Auto on 16 GiB keeps 2048 px proxies. Charge the complete decode even
  // for a tiny viewport. Leave room for resident models and interactive work.
  if (device.compact && (ramGiB < 14 || pixels > 25_000_000)) return false
  if (pixels <= originalPixelBudget(memory, false)) return true
  if (ramGiB < 14 || !photo.edit) return false
  const input = { edit: photo.edit, sample: photo.sample }
  if (directPreview(input) || (regionPixels && pointwise(input))) {
    // Allow a decoder, transfer and backing-store overlap, plus input,
    // output and display copies of a bounded region. Never count a crop
    // as a smaller sensor or assume that the encoded source is free.
    const workingBytes = pixels * 16 + (regionPixels ?? 0) * 16
    return availableGiB >= Math.max(pixels > 25_000_000 ? 7 : 4, 3.5 + workingBytes / 1024 ** 3)
  }
  // Normal 24 MP composites include portrait and manual liquify. Extra
  // neural inference, high resolution masters and depth retain the original
  // requirements, independently of what fraction is on screen.
  return pixels <= 25_000_000 && availableGiB >= 7 &&
    !photo.edit.develop?.neural && !photo.edit.lens?.enabled &&
    !master && !photo.edit.layers?.some((l) => l.visible && l.opacity && l.master)
}
