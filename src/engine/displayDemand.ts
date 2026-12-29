import type { Memory } from './analysisSize.ts'
import type { Photo } from '../core/model.ts'
import { previewHeadroom } from './previewMemory.ts'

// The viewer has already applied pane width, zoom and DPR. Undo its crop to
// find the minimum long edge of the *uncropped* working image. Round up so
// resizes by a few pixels can share one input throughout a gesture.
export function displayDemand(imageWidth: number, imageHeight: number, w = 1, h = 1) {
  const edge = Math.max(imageWidth / w, imageHeight / h)
  return Number.isFinite(edge) && edge > 0 ? Math.ceil(edge / 64) * 64 : 0
}

export function windowDemand() {
  if (typeof window === 'undefined') return 0
  const scale = window.devicePixelRatio || 1
  return displayDemand(window.innerWidth * scale, window.innerHeight * scale)
}

// Before the first RAW frame the viewer isn't mounted yet. Its parent is
// already laid out and bounds the fitted image, even with the rails hidden.
// Use the full stage as an upper bound, leaving the exact fit and any later
// change of crop, display or layout to the viewer.
export function rawFitDemand(
  photo: Pick<Photo, 'width' | 'height' | 'edit'>, w: number, h: number, dpr: number,
) {
  const { width, height, edit: { rotation, crop } } = photo
  if (!(w > 0 && h > 0 && width > 0 && height > 0 && dpr > 0)) return 0
  const [x, y] = rotation % 2 ? [height, width] : [width, height]
  const scale = Math.min(w / (x * (crop?.w ?? 1)), h / (y * (crop?.h ?? 1)))
  return displayDemand(x * scale * dpr, y * scale * dpr)
}

// Extra resolution is admitted once per decode. Keep the normal workspace
// minimum and never enlarge the source. Zoom beyond the working set uses
// the original-pixel inspector instead of allocating a zoom-sized canvas.
export function workingEdge(base: number, target: number, width: number, height: number,
  economy: boolean, memory?: Memory) {
  if (economy || !Number.isFinite(target) || target <= base || width <= 0 || height <= 0) return base
  const long = Math.max(width, height)
  const pixels = memory ? Math.floor(previewHeadroom(memory) / 128) : 10_000_000
  const cap = Math.sqrt(Math.min(pixels, 16_000_000) * long / Math.min(width, height))
  return Math.max(base, Math.min(long, Math.ceil(target), Math.floor(cap), 6144))
}
