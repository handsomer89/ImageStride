import type { Crop } from './model'

export type Size = { w: number; h: number }
export const full: Crop = { x: 0, y: 0, w: 1, h: 1 }

export const limit = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))
export function place(x: number, y: number, w: number, h: number): Crop {
  w = Math.min(1, w)
  h = Math.min(1, h)
  return { x: limit(x, 0, 1 - w), y: limit(y, 0, 1 - h), w, h }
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
