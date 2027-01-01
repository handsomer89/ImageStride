import type { Crop } from '../../core/model.ts'
import { sameGrid, type Region } from '../../engine/nativeWindow.ts'

type Size = { w: number; h: number }
export type PixelWindow = Crop & { imageWidth: number; imageHeight: number }

// x/y are offsets inside the displayed, already-cropped photo. Avoid creating
// a second canvas as large as an 8K image (or the 800% zoomed CSS rectangle).
export function visiblePixels(frame: Crop, pane: Size, dpr: number): PixelWindow {
  const left = Math.round(frame.x * dpr),
    top = Math.round(frame.y * dpr)
  const imageWidth = Math.max(1, Math.round(frame.w * dpr))
  const imageHeight = Math.max(1, Math.round(frame.h * dpr))
  const x = Math.max(0, -left),
    y = Math.max(0, -top)
  const w = Math.max(1, Math.min(imageWidth - x, Math.round(pane.w * dpr) - Math.max(0, left)))
  const h = Math.max(1, Math.min(imageHeight - y, Math.round(pane.h * dpr) - Math.max(0, top)))
  return { x, y, w, h, imageWidth, imageHeight }
}

type Transform = [number, number, number, number, number, number]
export type OriginalWindow = {
  transform: Transform
  region: Crop
  sample: number
}

// Invert the quarter-turn and horizontal flip from sourceFor. Only decode a
// visible patch of the original when comparing. Keep fractional crop edges
// so the before and after panes stay registered after an off-centre crop.
export function originalWindow(
  view: PixelWindow,
  crop: Crop,
  width: number,
  height: number,
  rotation: number,
  mirror: boolean,
): OriginalWindow {
  const w = view.imageWidth / crop.w,
    h = view.imageHeight / crop.h
  const turn = ((rotation % 4) + 4) % 4
  const cos = [1, 0, -1, 0][turn],
    sin = [0, 1, 0, -1][turn]
  const flip = mirror ? -1 : 1
  const a = (cos * flip * w) / width,
    b = (sin * h) / width
  const c = (-sin * flip * w) / height,
    d = (cos * h) / height
  const e = (a < 0 || c < 0 ? w : 0) - view.x - crop.x * w
  const f = (b < 0 || d < 0 ? h : 0) - view.y - crop.y * h
  const x0 = a ? -e / a : -f / b
  const y0 = c ? -e / c : -f / d
  const x1 = a ? (view.w - e) / a : (view.h - f) / b
  const y1 = c ? (view.w - e) / c : (view.h - f) / d
  const x = Math.max(0, Math.floor(Math.min(x0, x1)) - 1)
  const y = Math.max(0, Math.floor(Math.min(y0, y1)) - 1)
  const right = Math.min(width, Math.ceil(Math.max(x0, x1)) + 1)
  const bottom = Math.min(height, Math.ceil(Math.max(y0, y1)) + 1)
  // Never downsample at 100%, including sub-pixel crops rounded to whole pixels.
  const sample = Math.min(1, Math.max(Math.abs(a), Math.abs(b), Math.abs(c), Math.abs(d)) * 1.05)
  return { transform: [a, b, c, d, e, f], region: { x, y, w: right - x, h: bottom - y }, sample }
}

export function patchFor(target: OriginalWindow, width: number, height: number) {
  const { region: r, sample } = target
  const pad = Math.ceil(96 / sample)
  const x = Math.max(0, r.x - pad),
    y = Math.max(0, r.y - pad)
  const w = Math.min(width, r.x + r.w + pad) - x
  const h = Math.min(height, r.y + r.h + pad) - y
  return {
    region: { x, y, w, h },
    sample,
    resizeWidth: Math.ceil(w * sample),
    resizeHeight: Math.ceil(h * sample),
  }
}

function contains(a: Crop, b: Crop) {
  return a.x <= b.x && a.y <= b.y && a.x + a.w >= b.x + b.w && a.y + a.h >= b.y + b.h
}

export function covers(available: Pick<OriginalWindow, 'region' | 'sample'>, target: Pick<OriginalWindow, 'region' | 'sample'>) {
  return available.sample >= target.sample && contains(available.region, target.region)
}

// Only identical sampling grids can replace a fresh render.
export function coversRegion(area: Region, needed: Region) {
  return sameGrid(area, needed) && contains(area, needed)
}

// Reproject the verified source window, never the last displayed canvas.
export function detailPlacement(view: PixelWindow, region: Crop, width: number, height: number) {
  const sx = view.imageWidth / width, sy = view.imageHeight / height
  const covered = contains({ x: region.x * sx, y: region.y * sy, w: region.w * sx, h: region.h * sy }, view)
  return { sx, sy, covered }
}
