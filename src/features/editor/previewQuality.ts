import { windowGrade, type Region } from '../../engine/nativeWindow.ts'
import { sizeOf, type Photo } from '../../core/model.ts'
import type { Memory } from '../../engine/analysisSize.ts'
import { previewHeadroom, precisionBytes } from '../../engine/previewMemory.ts'
import { canComposite } from '../../engine/generation/geometry.ts'
import { pointwise } from '../../engine/pointwise.ts'
import { needsSkin } from '../../engine/precision/retouch.ts'
import { outputGeometry } from '../../engine/precision/geometry.ts'
import { canUsePrecision } from '../../engine/precision/policy.ts'
import { maxLinearBytes } from '../../../desktop/raw/linear-limit.mjs'
import type { PixelWindow } from './pixelWindow.ts'

export { pointwise }

type Size = { width: number; height: number }
type Candidate = Size & Partial<Pick<Photo, 'edit' | 'sample' | 'raw' | 'precisionSource'>>
type Device = {
  compact: boolean
  limitDetail?: boolean
  memoryProfile?: 'auto' | 'standard' | 'compact'
  previewMemory: () => Promise<Memory>
}

// Never stretch a proxy. Keep the existing reader warm around the boundary.
export function needsDetail(ratio: number, active: boolean) {
  return ratio > (active ? 0.95 : 1)
}

// The entire display is sampled from one native-pixel rectangle. Overscan
// allows small pans and zoom changes without another worker round trip.
export function detailRegion(view: PixelWindow, size: Size, pad: number, linear = false): Region {
  const grid = linear && (view.imageWidth < size.width || view.imageHeight < size.height)
    ? { width: view.imageWidth, height: view.imageHeight } : undefined
  const { width, height } = grid ?? size
  const sx = width / view.imageWidth, sy = height / view.imageHeight
  const x = Math.max(0, Math.floor(view.x * sx) - pad)
  const y = Math.max(0, Math.floor(view.y * sy) - pad)
  const w = Math.min(width, Math.ceil((view.x + view.w) * sx) + pad) - x
  const h = Math.min(height, Math.ceil((view.y + view.h) * sy) + pad) - y
  return grid ? { x, y, w, h, grid } : { x, y, w, h }
}

// Sensor eligibility is the same at fit and at native zoom. Allocation is
// checked separately against the live budget, including any layer masters.
export function fitColorCandidate(photo: Candidate) {
  return !!photo.edit && Math.max(photo.width, photo.height) <= 16384 &&
    canUsePrecision({ ...photo, edit: photo.edit })
}

function pixelAligned(photo: Photo) {
  if (!photo.edit.crop) return true
  const { left, top, stepX, stepY } = outputGeometry(photo, photo.edit, 0)
  return Number.isInteger(left) && Number.isInteger(top) && stepX === 1 && stepY === 1
}

// Always use the cropped export grid. Fractional crops have already
// been resolved before the RGB16 output is reduced for display.
export function fitGrid(photo: Photo, edge: number) {
  if (!Number.isSafeInteger(edge) || edge < 1 || edge > 6144 || !fitColorCandidate(photo)) return
  const size = sizeOf(photo)
  const { edit } = photo
  // At native size the viewer only has to replay operations that were
  // composed on the display canvas instead of the RGB16 work surface.
  if (edge >= Math.max(size.width, size.height) && !edit.layers?.length && pixelAligned(photo)) return
  if (edit.develop?.neural || previewPixels(photo) * 6 > maxLinearBytes) return
  const { width, height } = outputGeometry(photo, edit, edge)
  if (width * height <= 16_000_000) return { width, height }
}

export function usefulRegion(photo: Photo, view: PixelWindow, linear = false) {
  if (!windowGrade(photo)) return
  // Canvas2D resampling rounds differently when a fractional source
  // rectangle is translated into a smaller bitmap. Keep its full crop.
  if (!linear && (needsSkin(photo.edit) || !pixelAligned(photo))) return
  // Use one reader even when the viewport spans most of the image.
  // Admission charges the actual source footprint including filter margins.
  return detailRegion(view, sizeOf(photo), 128, linear)
}

export function limitsDetail(device?: Device) {
  return device?.limitDetail || (device?.compact && device.memoryProfile !== 'auto')
}

// Share the automatic composite budget with optional fit colour. Charge
// native RGB16 processing even when the destination is a small viewport.
export function previewRoom(memory: Memory, pixels: number, area: number) {
  if (memory.ramGiB < 8 || (memory.ramGiB < 14 && pixels > 12_000_000)) return 0
  return previewHeadroom(memory, precisionBytes(pixels) + area * 32 + 256 * 1024 ** 2)
}

export function fitsColorBudget(memory: Memory | undefined, pixels: number) {
  return !!memory && pixels > 0 && previewRoom(memory, pixels, 0) >= 2 * precisionBytes(pixels)
}

export function previewPixels(photo: Candidate) {
  const bg = photo.edit?.background
  const master = bg?.mode === 'image' ? bg.image?.master : undefined
  let pixels = Math.max(photo.width * photo.height, master ? master.width * master.height : 0)
  for (const layer of photo.edit?.layers ?? []) {
    if (layer.visible && layer.opacity && layer.master)
      pixels = Math.max(pixels, layer.master.width * layer.master.height)
  }
  return pixels
}

export async function previewPlan(
  photo: Candidate,
  device: Device | undefined,
  browserGiB?: number,
  regionPixels?: number,
  sample?: Memory,
): Promise<'full' | 'region' | false> {
  const pixels = previewPixels(photo)
  if (limitsDetail(device) || !(pixels > 0)) return false
  const input = photo.edit && { edit: photo.edit, sample: photo.sample }
  if (!canComposite(photo) && !fitColorCandidate(photo)) return false
  const area = regionPixels ?? 0
  if (regionPixels !== undefined && (!input || !windowGrade(input) || !Number.isSafeInteger(area) ||
    area <= 0 || area > photo.width * photo.height || (photo.precisionSource && !fitColorCandidate(photo)))) return false
  if (!device) return pixels <= (browserGiB && browserGiB < 8 ? 12_000_000 : 25_000_000) && (area ? 'region' : 'full')
  const memory = sample ?? await device.previewMemory()
  const headroom = previewRoom(memory, pixels, area)
  if (!headroom) return false
  if (area) return 'region'
  // Full composites can hold the source, intermediate surfaces and output
  // concurrently. Charge an additional working set for models and masters.
  const bg = photo.edit?.background
  const heavy = photo.edit?.develop?.neural || photo.edit?.lens?.enabled || (bg?.mode === 'image' && bg.image?.master) ||
    photo.edit?.layers?.some(l => l.visible && l.opacity && l.master)
  return headroom >= precisionBytes(pixels) * (heavy ? 3 : 2) && 'full'
}
