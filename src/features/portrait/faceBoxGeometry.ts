import type { Crop, Edit } from '../../core/model'
import type { Landmarks, Point } from '../../engine/portrait/types'

export type FaceMark = Crop & { index: number }

type Orientation = Pick<Edit, 'rotation' | 'mirror'>

// Uncommitted detections have no project transform. Undo the previous mirror,
// apply the relative quarter turns and mirror the resulting canvas if needed.
export function orientDetections(points: Landmarks, from: Orientation, to: Orientation): Landmarks {
  const turns = (to.rotation - from.rotation + 4) % 4
  function map(p: Point) {
    let x = from.mirror ? 1 - p.x : p.x
    let y = p.y
    for (let t = 0; t < turns; t++) {
      const oldX = x
      x = 1 - y
      y = oldX
    }
    return { ...p, x: to.mirror ? 1 - x : x, y }
  }
  return { faces: points.faces.map((row) => row.map(map)), bodies: points.bodies.map((row) => row.map(map)) }
}

// The landmarks already follow the current rotation and flip. Use the outer
// contour in both axes so portrait and landscape need no orientation special case.
const contour = [
  10, 338, 297, 284, 389, 454, 361, 397, 379, 400, 152, 176, 150, 172, 132, 234, 162, 54, 67, 109,
]

export function faceMark(points: Point[], index: number): FaceMark | undefined {
  let x0 = Infinity,
    y0 = Infinity,
    x1 = -Infinity,
    y1 = -Infinity
  for (const id of contour) {
    const p = points[id]
    if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) return
    x0 = Math.min(x0, p.x)
    x1 = Math.max(x1, p.x)
    y0 = Math.min(y0, p.y)
    y1 = Math.max(y1, p.y)
  }
  const w = x1 - x0,
    h = y1 - y0
  if (!(w > 0 && h > 0) || w > 2 || h > 2) return
  return { index, x: x0 - w * 0.055, y: y0 - h * 0.055, w: w * 1.11, h: h * 1.11 }
}

// Return CSS pixels local to the *cropped* photo. The photo container supplies
// pan offsets. Cull offscreen controls so keyboard focus never scrolls the pane.
export function placeMark(
  mark: FaceMark,
  crop: Crop,
  frame: Crop,
  pane: { w: number; h: number },
): FaceMark | undefined {
  if (!(crop.w > 0 && crop.h > 0 && frame.w > 0 && frame.h > 0 && pane.w > 0 && pane.h > 0)) return
  const sx = frame.w / crop.w,
    sy = frame.h / crop.h
  const left = (mark.x - crop.x) * sx,
    top = (mark.y - crop.y) * sy
  const right = left + mark.w * sx,
    bottom = top + mark.h * sy
  const x = Math.max(0, left),
    y = Math.max(0, top)
  const w = Math.min(frame.w, right) - x,
    h = Math.min(frame.h, bottom) - y
  if (w < 3 || h < 3 || w * h < (right - left) * (bottom - top) * 0.25) return
  if (frame.x + x >= pane.w || frame.y + y >= pane.h || frame.x + x + w <= 0 || frame.y + y + h <= 0) return
  return { index: mark.index, x, y, w, h }
}
