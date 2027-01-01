import type { Edit } from '../../core/model.ts'
import type { LinearSurface, Rgb16 } from './surface.ts'
import { fromDisplay, toDisplay } from './color.ts'

// Crop fractions refer to the full oriented image. Round the two canvas
// sizes separately, just like cropCanvas and resize, but sample only once.
export function outputGeometry(
  input: Pick<LinearSurface, 'width' | 'height' | 'domain'>, edit: Edit, maxEdge: number, grid = input.domain?.output,
) {
  const { rotation, crop } = edit
  if (!Number.isInteger(rotation) || rotation < 0 || rotation > 3 || !Number.isFinite(maxEdge) || maxEdge < 0)
    throw RangeError('Invalid output geometry')
  const fullWidth = rotation % 2 ? input.height : input.width
  const fullHeight = rotation % 2 ? input.width : input.height
  const { x, y, w, h } = crop ?? { x: 0, y: 0, w: 1, h: 1 }
  if (!(x >= 0 && y >= 0 && w > 0 && h > 0 && x + w <= 1.0000001 && y + h <= 1.0000001))
    throw RangeError('Invalid crop')
  const snap = (v: number) => Math.abs(v - Math.round(v)) < 1e-9 ? Math.round(v) : v
  const left = snap(x * fullWidth), top = snap(y * fullHeight)
  const spanX = Math.min(fullWidth - left, snap(w * fullWidth))
  const spanY = Math.min(fullHeight - top, snap(h * fullHeight))
  if (!(spanX > 0 && spanY > 0)) throw RangeError('Invalid crop')
  const cw = Math.max(1, Math.round(spanX)), ch = Math.max(1, Math.round(spanY))
  const scale = maxEdge ? Math.min(1, maxEdge / Math.max(cw, ch)) : 1
  // A window must land on the same grid as its parent, without re-rounding
  // either axis after the fractional viewport crop.
  const width = grid?.width ?? Math.max(1, Math.round(cw * scale))
  const height = grid?.height ?? Math.max(1, Math.round(ch * scale))
  return { width, height, fullWidth, fullHeight, left, top, stepX: spanX / width, stepY: spanY / height }
}

// Inverse map a row of the oriented image to the input RGB array. Mirror
// applies horizontally after the clockwise quarter-turns, just like orient().
export function inputSteps({ width, height }: LinearSurface, { rotation, mirror }: Edit) {
  const [origin, dx, dy] = [
    [0, 1, width],
    [width * (height - 1), -width, 1],
    [width * height - 1, -1, -width],
    [width - 1, width, -1],
  ][rotation]
  const offset = mirror ? (rotation % 2 ? height : width) - 1 : 0
  return { start: 3 * (origin + dx * offset), step: 3 * (mirror ? -dx : dx), row: 3 * dy }
}

type Geometry = ReturnType<typeof outputGeometry>
export function outputRows(geometry: Geometry, image: Rgb16) {
  const { width, height, fullWidth, left, top, stepX, stepY } = geometry
  const { data } = image
  if (Number.isInteger(left) && Number.isInteger(top) && stepX === 1 && stepY === 1) {
    return (tile: Float32Array, start: number, y: number) => {
      if (y < top || y >= top + height) return
      let p = 3 * (y - top) * width
      const end = start + 3 * (left + width)
      for (let i = start + 3 * left; i < end; i++) data[p++] = Math.round(tile[i] * 257)
    }
  }

  // Area filter in linear light. Reuse row sums across stripe boundaries.
  // Keep both sums in double precision. A Float32 round between axes can
  // put a translated fractional crop on the other side of a code boundary.
  const linear = new Float32Array(fullWidth * 3)
  const first = 3 * Math.floor(left)
  const end = 3 * Math.min(fullWidth, Math.ceil(left + width * stepX))
  const row = new Float64Array(width * 3)
  const sum = new Float64Array(width * 3)
  let outY = 0
  return (tile: Float32Array, start: number, y: number) => {
    if (outY === height || y + 1 <= top) return
    for (let i = first; i < end; i++) linear[i] = fromDisplay(tile[start + i])
    for (let x = 0; x < width; x++) {
      const a = left + stepX * x, b = Math.min(fullWidth, left + stepX * (x + 1))
      let r = 0, g = 0, blue = 0
      for (let sx = Math.floor(a); sx < b; sx++) {
        const w = Math.min(b, sx + 1) - Math.max(a, sx)
        r += w * linear[3 * sx]
        g += w * linear[3 * sx + 1]
        blue += w * linear[3 * sx + 2]
      }
      row[3 * x] = r / stepX
      row[3 * x + 1] = g / stepX
      row[3 * x + 2] = blue / stepX
    }
    while (outY < height) {
      const a = top + outY * stepY, b = top + (outY + 1) * stepY
      const weight = Math.min(y + 1, b) - Math.max(y, a)
      if (weight > 0) {
        for (let i = 0; i < row.length; i++) sum[i] += weight * row[i]
      }
      if (b > y + 1 + 1e-10) break
      const offset = outY * row.length
      for (let i = 0; i < sum.length; i++) {
        data[offset + i] = Math.round(257 * toDisplay(sum[i] / stepY))
        sum[i] = 0
      }
      outY++
      if (b >= y + 1) break
    }
  }
}
