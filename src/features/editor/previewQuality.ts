import { nativeWindow, windowGrade } from '../../engine/nativeWindow.ts'
import { sizeOf, type Photo } from '../../core/model.ts'
import type { Memory } from '../../engine/analysisSize.ts'
import { previewHeadroom } from '../../engine/previewMemory.ts'
import { directPreview } from '../../engine/fullSize.ts'
import { canComposite } from '../../engine/generation/geometry.ts'
import { pointwise } from '../../engine/pointwise.ts'
import { byteCandidate } from '../../engine/byteSourceKind.ts'
import { outputGeometry } from '../../engine/precision/geometry.ts'
import { maxLinearBytes } from '../../../desktop/raw/linear-limit.mjs'
import {
  automaticPixels, automaticRegion, needsResidentRegion, residentRegion,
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

// imageWidth/Height already include the actual display DPR and the crop.
// Require a little extra detail to enter, and keep a warm frame near 1:1.
export function needsDetail(ratio: number, active: boolean, actual = false) {
  // Explicit 100% must not stretch a proxy even within the wheel dead band.
  return ratio > (actual ? 1 : active ? 0.95 : 1.06)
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

function linearRaw(photo: Candidate) {
  return !!photo.raw && photo.precisionSource === 'raw' && !photo.transparent &&
    photo.width * photo.height * 6 <= maxLinearBytes && Math.max(photo.width, photo.height) <= 16384
}

// Stay within the existing automatic full-frame route. The live memory
// budget is checked before starting, and while the render is in progress.
export function fitColorCandidate(photo: Candidate) {
  return photo.width * photo.height <= automaticPixels && (linearRaw(photo) ||
    (!photo.raw && (photo.precisionSource === 'png16' || byteCandidate(photo)) && !photo.transparent &&
      photo.width * photo.height * 6 <= maxLinearBytes && Math.max(photo.width, photo.height) <= 16384))
}

// Give longer CPU passes more quiet time. Use the actual committed preview
// backend, not the hardware preference (WebGPU can fall back to CPU).
export function fitColorDelay(photo: Size, gpu = false) {
  const load = photo.width * photo.height / automaticPixels
  return Math.round(1500 * Math.max(1, gpu ? load : 2 * load))
}

function pixelAligned(photo: Photo) {
  if (!photo.edit.crop) return true
  const { left, top, stepX, stepY } = outputGeometry(photo, photo.edit, 0)
  return Number.isInteger(left) && Number.isInteger(top) && stepX === 1 && stepY === 1
}

// Fit runs the full dependency chain before reduction. Its eligibility
// cannot be used for a partial window or interactive GPU selection.
export function fitColorEdge(photo: Photo, canvas: Size) {
  if (!fitColorCandidate(photo)) return
  const { edit } = photo
  if ((byteCandidate(photo) && edit.crop) || edit.develop?.neural) return
  if (!pointwise({ sample: photo.sample, edit: {
    ...edit, rotation: 0, mirror: false, crop: null, develop: undefined,
    mixer: undefined, manualMixer: undefined, curves: undefined, manualCurves: undefined,
    finish: undefined, lut: undefined, syncedEffects: undefined, warps: [], spots: [],
    values: { ...edit.values, grain: 0, sharpness: 0, vignette: 0 },
  } })) return
  const edge = Math.max(canvas.width, canvas.height)
  if (!Number.isSafeInteger(edge) || edge < 1 || edge > 6144 || canvas.width * canvas.height > 16_000_000) return
  const grid = outputGeometry(photo, edit, edge)
  // Fractional crops already resample the native output. Reducing it a
  // second time is not equivalent to the single area pass below.
  if (!pixelAligned(photo)) return
  // Do not stretch a mismatched grid, even by one pixel.
  if (grid.width === canvas.width && grid.height === canvas.height && Math.max(grid.stepX, grid.stepY) > 1)
    return edge
}

// Derive the output grid from Fit, independent of the current zoom, worker
// proxy and CSS rounding. Match the output renderer on both dimensions.
export function fitGrid(photo: Photo, edge: number) {
  if (!Number.isSafeInteger(edge) || edge <= 0) return
  const { width, height } = outputGeometry(photo, photo.edit, edge)
  if (fitColorEdge(photo, { width, height })) return { width, height }
}

export function usefulRegion(photo: Photo, view: PixelWindow, linear = false, resident = false, editing = false) {
  const pixels = photo.width * photo.height
  if (pixels < 2_000_000 || (linear && !photo.raw && !resident) || !windowGrade(photo)) return
  // Canvas2D resampling rounds differently when a fractional source
  // rectangle is translated into a smaller bitmap. Keep its full crop.
  if (!linear && !pixelAligned(photo)) return
  const grid = sizeOf(photo)
  // A 4K physical viewport already exceeds 8 MP. Shrink only the margin;
  // never subsample the visible pixels or drop the coverage test's two pixels.
  const warm = linear && resident && linearRaw(photo)
  for (const pad of editing ? [48, 16, 2] : [128, 48, 16, 2]) {
    const area = detailRegion(view, grid, pad)
    const { w, h } = nativeWindow(photo, area)
    const size = w * h
    if (size >= pixels / 2 || size > (warm ? residentRegion : automaticRegion)) continue
    if (needsResidentRegion(photo, size) && (!warm || size < 100_000 || !pointwise(photo))) continue
    return area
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

export async function previewPlan(
  photo: Candidate,
  device: Device | undefined,
  browserGiB?: number,
  regionPixels?: number,
  resident = false,
): Promise<'full' | 'region' | false> {
  const bg = photo.edit?.background
  const master = bg?.mode === 'image' ? bg.image?.master : undefined
  let pixels = Math.max(photo.width * photo.height, master ? master.width * master.height : 0)
  for (const layer of photo.edit?.layers ?? []) {
    if (layer.visible && layer.opacity && layer.master)
      pixels = Math.max(pixels, layer.master.width * layer.master.height)
  }
  if (limitsDetail(device) || !(pixels > 0)) return false
  const input = photo.edit && { edit: photo.edit, sample: photo.sample }
  const area = regionPixels && input && windowGrade(input) ? regionPixels : 0
  if (regionPixels !== undefined && (!Number.isSafeInteger(regionPixels) || regionPixels <= 0 ||
      regionPixels > residentRegion || regionPixels >= pixels / 2)) return false
  if (regionPixels !== undefined && needsResidentRegion(photo, regionPixels)) {
    // No master, fallback decode or idle whole-image upgrade. Retain the
    // full sensor reservation used by withPrecisionBudget even for a crop.
    if (!device || !resident || !linearRaw(photo) || !input || !pointwise(input) || area < 100_000) return false
    const memory = await device.previewMemory()
    return memory.ramGiB >= 14 && previewHeadroom(memory, pixels * 48 + area * 32 + 256 * 1024 ** 2) > 0 && 'region'
  }
  if (!canComposite(photo) || pixels > automaticPixels) return false
  if (!device) return pixels <= (browserGiB && browserGiB < 8 ? 12_000_000 : 25_000_000) && (area ? 'region' : 'full')
  const memory = await device.previewMemory()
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
  const heavy = photo.edit?.develop?.neural || photo.edit?.lens?.enabled || master ||
    photo.edit?.layers?.some(l => l.visible && l.opacity && l.master)
  if (ramGiB < 24 && (pixels > 25_000_000 || (pixels > 12_000_000 && (heavy || !input)))) return false
  return headroom >= sensor * (heavy ? 3 : 2) && 'full'
}

export async function fitsPreview(...args: Parameters<typeof previewPlan>) {
  return !!await previewPlan(...args)
}
