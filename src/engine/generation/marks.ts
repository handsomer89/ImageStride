import { paint, type BrushStroke, type MaskPoint } from '../masks/brush.ts'
import { lassoMask } from '../healing/lasso.ts'
import type { Mask } from './selection.ts'
import { includeObject, protectObject, type ObjectMark, type PointTool } from './object.ts'

export type ToolStroke = BrushStroke | { mode: 'lasso'; points: MaskPoint[] }
export type SelectionTool = ToolStroke['mode'] | PointTool
export type Mark = ToolStroke | { mode: 'protect'; skin: Uint8Array } | ObjectMark
export function latestObject(marks: Mark[]) {
  for (let i = marks.length - 1; i >= 0; i--) {
    const mark = marks[i]
    if (mark.mode === 'object') return mark
  }
}
type MarkHistory = { marks: Mark[]; future: Mark[] }
type Action = { type: 'draw'; mark: Mark } | { type: 'undo' | 'redo' } | { type: 'reset'; marks?: Mark[] }
export const maxMarks = 256
export const emptyMarks: MarkHistory = { marks: [], future: [] }

export function updateMarks(current: MarkHistory, action: Action): MarkHistory {
  const { marks, future } = current
  switch (action.type) {
    case 'reset':
      return { marks: action.marks ?? [], future: [] }
    case 'draw':
      return marks.length < maxMarks ? { marks: [...marks, action.mark], future: [] } : current
    case 'undo':
      return marks.length ? { marks: marks.slice(0, -1), future: [marks.at(-1)!, ...future] } : current
    case 'redo':
      return future.length ? { marks: [...marks, future[0]], future: future.slice(1) } : current
  }
}

// One explicit skin subtraction is a single, reversible mark. A later brush
// can paint back an incorrectly classified petal, label or garment.
function applyMark(mask: Mask, mark: Mark) {
  const { width, height, alpha } = mask
  if (mark.mode === 'object') return
  if (mark.mode === 'protect') {
    if (mark.skin.length !== alpha.length) throw Error('皮肤选区与照片尺寸不匹配')
    for (let i = 0; i < alpha.length; i++) {
      const amount = mark.skin[i]
      if (!alpha[i] || amount < 24) continue
      alpha[i] = amount >= 96 ? 0 : Math.round((alpha[i] * (96 - amount)) / 72)
    }
  } else if (mark.mode === 'lasso') {
    if (mark.points.length < 3) return
    // The lasso helper works on integer scanlines. Translate cell centres
    // so a shape following the outer border can select every edge pixel.
    const points = mark.points.map((p) => ({ x: p.x * width - 0.5, y: p.y * height - 0.5 }))
    const { x, y, w, h, ink } = lassoMask(points, width, height, 0)
    for (let v = 0, i = 0; v < h; v++)
      for (let u = 0; u < w; u++, i++) {
        if (ink[i]) alpha[(y + v) * width + x + u] = 255
      }
  } else paint(alpha, width, height, mark)
}

export type LastRaster = { base: Mask; marks: Mark[]; result: Mask }
export function rasterize(base: Mask, marks: Mark[], previous?: LastRaster): Mask {
  if (!marks.length) return base
  // Appending a brush stroke should not replay a long painting session.
  // The cache is one raster, not one full-resolution allocation per step.
  const canAppend =
    marks[marks.length - 1].mode !== 'object' &&
    previous?.base === base &&
    previous.marks.length + 1 === marks.length &&
    previous.marks.every((mark, i) => mark === marks[i])
  const canvas = { ...base, alpha: (canAppend ? previous.result : base).alpha.slice() }
  if (canAppend) applyMark(canvas, marks[marks.length - 1])
  else {
    const object = latestObject(marks)
    let index = 0
    if (object?.raster && object.protect) {
      // Apply the latest SAM prediction where this point sequence started.
      // It can protect a foreground inside a hand-painted background while
      // subsequent brush corrections still win when refining the points.
      let first = marks.length
      for (let i = marks.length - 1; i >= 0; i--) {
        const mark = marks[i]
        if (mark.mode !== 'object') continue
        if (!mark.raster) break
        first = i
      }
      while (index < first) applyMark(canvas, marks[index++])
      protectObject(canvas, object.raster)
    } else if (object?.raster) {
      // Local redraw keeps its original semantics: the predicted selection
      // adds to the starting mask and all manual corrections take precedence.
      includeObject(canvas, object.raster)
    }
    for (; index < marks.length; index++) applyMark(canvas, marks[index])
  }
  return canvas
}
