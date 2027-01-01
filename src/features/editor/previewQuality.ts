import { nativeWindow, windowGrade } from '../../engine/nativeWindow.ts'
import { sizeOf, type Photo } from '../../core/model.ts'
import type { Memory } from '../../engine/analysisSize.ts'
import { previewHeadroom } from '../../engine/previewMemory.ts'
import { directPreview } from '../../engine/fullSize.ts'
import { canComposite } from '../../engine/generation/geometry.ts'
import { pointwise } from '../../engine/pointwise.ts'
import { outputGeometry } from '../../engine/precision/geometry.ts'
import { precisionPhoto, precisionFallbackReason } from '../../engine/precision/policy.ts'
import { maxLinearBytes } from '../../../desktop/raw/linear-limit.mjs'
import {
  automaticPixels, needsResidentRegion, residentRegion,
} from '../../engine/precision/previewInput.ts'
import type { PixelWindow } from './pixelWindow.ts'

export { pointwise }

type Size = { width: number; height: number }
type Candidate = Size & Partial<Pick<Photo, 'edit' | 'sample' | 'raw' | 'precisionSource' | 'transparent'>>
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
export function detailRegion(view: PixelWindow, { width, height }: Size, pad = 320) {
  const sx = width / view.imageWidth, sy = height / view.imageHeight
  const x = Math.max(0, Math.floor(view.x * sx) - pad)
  const y = Math.max(0, Math.floor(view.y * sy) - pad)
  const w = Math.min(width, Math.ceil((view.x + view.w) * sx) + pad) - x
  const h = Math.min(height, Math.ceil((view.y + view.h) * sy) + pad) - y
  return { x, y, w, h }
}

function supportsWindow(photo: Candidate) {
  return precisionPhoto(photo) && photo.width * photo.height * 6 <= maxLinearBytes &&
    Math.max(photo.width, photo.height) <= 16384
}

// Stay within the existing automatic full-frame route. The live memory
// budget is checked before starting, and while the render is in progress.
export function fitColorCandidate(photo: Candidate) {
  return supportsWindow(photo) && photo.width * photo.height <= automaticPixels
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
  if (edit.develop?.neural || precisionFallbackReason(photo) || previewPixels(photo) > automaticPixels) return
  const { width, height } = outputGeometry(photo, edit, edge)
  if (width * height <= residentRegion) return { width, height }
}

// Use the same bounds when choosing a window and when admitting the read.
// Only pointwise edits can use the extended budget of a resident source.
function regionFits(photo: Candidate, area: number, resident: boolean) {
  if (!Number.isSafeInteger(area) || area <= 0 || area > residentRegion || area >= photo.width * photo.height / 2)
    return false
  return !needsResidentRegion(photo, area) || (resident && supportsWindow(photo) && !!photo.edit &&
    pointwise({ edit: photo.edit, sample: photo.sample }))
}

export function usefulRegion(photo: Photo, view: PixelWindow, linear = false, resident = false, editing = false) {
  if (!windowGrade(photo)) return
  // Canvas2D resampling rounds differently when a fractional source
  // rectangle is translated into a smaller bitmap. Keep its full crop.
  if (!linear && !pixelAligned(photo)) return
  const grid = sizeOf(photo)
  // A 4K physical viewport already exceeds 8 MP. Shrink only the margin;
  // never subsample the visible pixels or drop the coverage test's two pixels.
  for (const pad of editing ? [48, 16, 2] : [128, 48, 16, 2]) {
    const area = detailRegion(view, grid, pad)
    const { w, h } = nativeWindow(photo, area)
    if (regionFits(photo, w * h, linear && resident)) return area
  }
}

export function limitsDetail(device?: Device) {
  return device?.limitDetail || (device?.compact && device.memoryProfile !== 'auto')
}

// Share the automatic composite budget with optional fit colour. Charge
// native RGB16 processing even when the destination is a small viewport.
export function previewRoom(memory: Memory, pixels: number, area: number) {
  if (memory.ramGiB < 8 || (memory.ramGiB < 14 && pixels > 12_000_000)) return 0
  return previewHeadroom(memory, pixels * 48 + area * 32 + 256 * 1024 ** 2)
}

export function fitsColorBudget(memory: Memory | undefined, pixels: number) {
  return !!memory && pixels > 0 && previewRoom(memory, pixels, 0) >= 2 * pixels * 48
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
  resident = false,
  sample?: Memory,
): Promise<'full' | 'region' | false> {
  const pixels = previewPixels(photo)
  if (limitsDetail(device) || !(pixels > 0)) return false
  const input = photo.edit && { edit: photo.edit, sample: photo.sample }
  const area = regionPixels && input && windowGrade(input) ? regionPixels : 0
  if (regionPixels !== undefined && !regionFits(photo, regionPixels, resident)) return false
  if (area && needsResidentRegion(photo, area)) {
    // No master, fallback decode or idle whole-image upgrade. Retain the
    // full sensor reservation used by withPrecisionBudget even for a crop.
    if (!device) return false
    const memory = sample ?? await device.previewMemory()
    return previewRoom(memory, pixels, area) > 0 && 'region'
  }
  if (!canComposite(photo) || pixels > automaticPixels) return false
  if (!device) return pixels <= (browserGiB && browserGiB < 8 ? 12_000_000 : 25_000_000) && (area ? 'region' : 'full')
  const memory = sample ?? await device.previewMemory()
  const { ramGiB } = memory
  if (device.compact && pixels > 25_000_000) return false
  const sensor = pixels * 48
  const headroom = previewRoom(memory, pixels, area)
  if (!headroom) return false
  if (area || (input && directPreview(input))) {
    // Even with spare RAM, leave the reader available for edits and pans.
    // Do not launch an idle full-frame grade behind the active viewport.
    if (pixels > 25_000_000 && headroom < sensor) return false
    return area ? 'region' : 'full'
  }
  // Full composites can hold the source, intermediate surfaces and output
  // concurrently. Charge an additional working set for models and masters.
  const bg = photo.edit?.background
  const heavy = photo.edit?.develop?.neural || photo.edit?.lens?.enabled || (bg?.mode === 'image' && bg.image?.master) ||
    photo.edit?.layers?.some(l => l.visible && l.opacity && l.master)
  if (ramGiB < 24 && (pixels > 25_000_000 || (pixels > 12_000_000 && (heavy || !input)))) return false
  return headroom >= sensor * (heavy ? 3 : 2) && 'full'
}
