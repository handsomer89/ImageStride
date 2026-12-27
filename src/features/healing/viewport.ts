import type { HealingPoint as Point } from '../../engine/healing/index'
export type Bounds = { width: number; height: number }
type View = { center: Point; zoom: number }
export type Frame = { x: number; y: number; width: number; height: number; scale: number; center: Point }
export const middle = { x: 0.5, y: 0.5 }
export const fit: View = { center: middle, zoom: 0 }
const clamp = (a: number, lo: number, hi: number) => Math.max(lo, Math.min(a, hi))
export const onImage = ({ x, y }: Point) => ({ x: clamp(x, 0, 1), y: clamp(y, 0, 1) })
// Clip to the first boundary along the actual path. Clamping each coordinate
// independently would paint a long streak down an edge while outside the photo.
export function stopAtEdge(from: Point, to: Point): Point {
  const dx = to.x - from.x,
    dy = to.y - from.y
  let t = 1
  if (to.x < 0) t = Math.min(t, -from.x / dx)
  if (to.x > 1) t = Math.min(t, (1 - from.x) / dx)
  if (to.y < 0) t = Math.min(t, -from.y / dy)
  if (to.y > 1) t = Math.min(t, (1 - from.y) / dy)
  return onImage({ x: from.x + dx * t, y: from.y + dy * t })
}
export const screen = (p: Point, f: Frame): Point => ({ x: f.x + f.width * p.x, y: f.y + f.height * p.y })
export const local = (p: Point, f: Frame): Point => ({ x: (p.x - f.x) / f.width, y: (p.y - f.y) / f.height })

export function fitScale(image: Bounds, box: Bounds) {
  return Math.min(Math.max(1, box.width - 42) / image.width, Math.max(1, box.height - 42) / image.height)
}
export function layout(image: Bounds, box: Bounds, view: View, dpr: number): Frame {
  const scale = view.zoom ? view.zoom / dpr : fitScale(image, box)
  const width = scale * image.width,
    height = scale * image.height
  function origin(available: number, extent: number, center: number) {
    return extent < available
      ? (available - extent) / 2
      : clamp(available / 2 - extent * center, available - extent, 0)
  }
  const x = origin(box.width, width, view.center.x)
  const y = origin(box.height, height, view.center.y)
  return {
    x,
    y,
    width,
    height,
    scale,
    center: { x: (box.width / 2 - x) / width, y: (box.height / 2 - y) / height },
  }
}
export function zoomAround(frame: Frame, dpr: number, zoom: number, point: Point = frame.center): View {
  if (!zoom) return fit
  const z = clamp(zoom, 0.025, 32)
  const ratio = (frame.scale * dpr) / z
  return {
    zoom: z,
    center: {
      x: point.x + (frame.center.x - point.x) * ratio,
      y: point.y + (frame.center.y - point.y) * ratio,
    },
  }
}
