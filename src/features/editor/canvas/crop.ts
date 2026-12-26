import type { Crop } from '../../../core/model'

export type Point = { x: number; y: number }
export type Size = { w: number; h: number }
export const full: Crop = { x: 0, y: 0, w: 1, h: 1 }
export const handles = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'] as const
export type Edge = (typeof handles)[number] | 'move'

const limit = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))
function place(x: number, y: number, w: number, h: number): Crop {
  w = Math.min(1, w)
  h = Math.min(1, h)
  return { x: limit(x, 0, 1 - w), y: limit(y, 0, 1 - h), w, h }
}
export function centered(crop: Crop) {
  return place((1 - crop.w) / 2, (1 - crop.h) / 2, crop.w, crop.h)
}

export function move(crop: Crop, delta: Point) {
  return place(crop.x + delta.x, crop.y + delta.y, crop.w, crop.h)
}

export function drawCrop(anchor: Point, delta: Point, ratio: number, frame: Size, photo: Size) {
  const east = delta.x > 0 || (!delta.x && anchor.x <= 0.5)
  const south = delta.y > 0 || (!delta.y && anchor.y <= 0.5)
  const edge = south ? (east ? 'se' : 'sw') : east ? 'ne' : 'nw'
  const box = dragCrop({ ...anchor, w: 0, h: 0 }, edge, delta, ratio, frame, photo)
  if (box.w * frame.w < 12 || box.h * frame.h < 12 || box.w * photo.w < 1 || box.h * photo.h < 1) return
  return box
}

// A shape is expressed in normalized source coordinates. Use the last
// manually drawn rectangle as the reference for the whole sequence of
// aspect changes. A clipped first choice must not shrink every later choice.
export function reshape(base: Crop, ratio: number, photo: Size) {
  if (!ratio || Math.abs(ratio - base.w / base.h) < 1e-12) return base
  const low = Math.max(1 / photo.w, ratio / photo.h)
  const w = limit(Math.sqrt(base.w * base.h * ratio), low, Math.min(1, ratio))
  const h = w / ratio
  return place(base.x + (base.w - w) / 2, base.y + (base.h - h) / 2, w, h)
}

export function dragCrop(
  start: Crop,
  edge: Edge,
  delta: Point,
  ratio: number,
  frame: Size,
  photo: Size,
  fromCenter = false,
): Crop {
  if (edge === 'move') return move(start, delta)
  const sx = edge.includes('e') ? 1 : edge.includes('w') ? -1 : 0
  const sy = edge.includes('s') ? 1 : edge.includes('n') ? -1 : 0
  const anchorX = fromCenter ? 0 : sx
  const anchorY = fromCenter ? 0 : sy
  const ax = start.x + ((1 - anchorX) * start.w) / 2
  const ay = start.y + ((1 - anchorY) * start.h) / 2
  const extent = (p: number, sign: number) => (sign > 0 ? 1 - p : sign < 0 ? p : 2 * Math.min(p, 1 - p))
  const maxW = extent(ax, anchorX)
  const maxH = extent(ay, anchorY)
  const minW = Math.min(Math.max(28 / frame.w, 1 / photo.w), start.w)
  const minH = Math.min(Math.max(28 / frame.h, 1 / photo.h), start.h)
  let w = start.w + sx * delta.x * (fromCenter ? 2 : 1)
  let h = start.h + sy * delta.y * (fromCenter ? 2 : 1)
  if (ratio) {
    // Project the pointer onto the constrained diagonal in screen pixels,
    // not in the unit square. Edges retain the opposite edge's midpoint.
    const k = frame.h / ratio / frame.w
    const target = !sx ? h * ratio : !sy ? w : (w + h * ratio * k * k) / (1 + k * k)
    w = limit(target, Math.max(minW, minH * ratio), Math.min(maxW, maxH * ratio))
    h = w / ratio
  } else {
    w = limit(w, minW, maxW)
    h = limit(h, minH, maxH)
  }
  return place(ax - ((1 - anchorX) * w) / 2, ay - ((1 - anchorY) * h) / 2, w, h)
}

export type Guide = 'thirds' | 'golden' | 'diagonal' | 'off'
export const guides: Record<Guide, string> = {
  thirds: '三分线',
  golden: '黄金分割',
  diagonal: '对角线',
  off: '无参考线',
}

export function guideLines(mode: Guide, w: number, h: number): [number, number, number, number][] {
  if (mode === 'off' || !w || !h) return []
  if (mode === 'diagonal') {
    // A 45° line from each corner, with only two distinct lines on a square.
    const s = Math.min(w, h)
    if (Math.abs(w - h) < 0.5)
      return [
        [0, 0, w, h],
        [0, h, w, 0],
      ]
    return [
      [0, 0, s, s],
      [w, 0, w - s, s],
      [0, h, s, h - s],
      [w, h, w - s, h - s],
    ]
  }
  const t = mode === 'golden' ? (3 - Math.sqrt(5)) / 2 : 1 / 3
  return [
    [w * t, 0, w * t, h],
    [w * (1 - t), 0, w * (1 - t), h],
    [0, h * t, w, h * t],
    [0, h * (1 - t), w, h * (1 - t)],
  ]
}
