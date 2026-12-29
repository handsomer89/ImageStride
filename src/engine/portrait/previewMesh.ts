import type { Edit } from '../../core/model.ts'
import { previewGuard } from '../guard/index.ts'
import { contour } from '../guard/mask.ts'
import { unpack, type Raster } from '../masks/raster.ts'
import { valuesFor } from './settings.ts'
import { sculptField, type MeshCell } from './shape.ts'

// Cover the bilinear colour footprint, then both taps of the mask lookup.
// Only uniform 0 and 255 have a shortcut. Every other value means mixed.
function coverage(input: ImageData, map: Raster, data: Uint8Array) {
  const { w, h } = map
  const sx = w / input.width, sy = h / input.height
  const clamp = (n: number, size: number) => Math.max(0, Math.min(n, size - 1))
  return (left: number, top: number, right: number, bottom: number) => {
    const x0 = clamp(Math.floor((left - 0.5) * sx - 0.5), w)
    const y0 = clamp(Math.floor((top - 0.5) * sy - 0.5), h)
    const x1 = clamp(Math.ceil((right + 1.5) * sx - 0.5), w)
    const y1 = clamp(Math.ceil((bottom + 1.5) * sy - 0.5), h)
    const value = data[y0 * w + x0]
    if (value !== 0 && value !== 255) return 1
    for (let y = y0; y <= y1; y++)
      for (let i = y * w + x0; i <= y * w + x1; i++)
        if (data[i] !== value) return 1
    return value
  }
}

export function previewTrace({ width, height }: ImageData, edit: Edit) {
  const p = edit.portrait
  if (!p || edit.warps.length) return
  return sculptField(width, height,
    p.landmarks.faces.map((points, face) => ({ points, params: valuesFor(p, { face }) })),
    p.landmarks.bodies.map((points, body) => ({ points, params: valuesFor(p, { body }) })), 4)
}

// The drag worker owns an immutable, opaque plate. Callbacks consume the
// two mesh rows and the scratch pixel synchronously, before they are reused.
export function previewMesh(
  input: ImageData, edit: Edit, cell: MeshCell<void>,
  point: (x: number, y: number, rgba: Uint8ClampedArray) => void,
  trace = previewTrace(input, edit),
): boolean {
  if (!trace) return false
  const { width, height, data } = input
  const active = edit.guard?.enabled && edit.guard.strength > 0 ? previewGuard(input, edit.guard) : undefined
  const guard = active?.guard
  const mask = guard && coverage(input, guard.matte, contour(guard))
  const freeze = guard?.freeze && coverage(input, guard.freeze, unpack(guard.freeze))
  const full = guard?.strength === 100
  const pixel = new Uint8ClampedArray(4)
  let emitted = false
  trace(0, height, (index, sx, sy) => {
    const i = index * 4
    pixel[3] = 0
    active!.passes.portrait(input, pixel, i, sx, sy, 0)
    if (pixel[3] && (pixel[0] !== data[i] || pixel[1] !== data[i + 1] || pixel[2] !== data[i + 2])) {
      point(index % width, Math.floor(index / width), pixel)
      emitted = true
    }
  }, 0, width, (x, y, step, top, bottom, k) => {
    if (mask) {
      // The inverse map is bilinear, so its extrema lie at cell corners.
      const r = x + step, b = y + step
      const left = Math.min(x - top[k], x - bottom[k], r - top[k + 2], r - bottom[k + 2])
      const right = Math.max(x - top[k], x - bottom[k], r - top[k + 2], r - bottom[k + 2])
      const first = Math.min(y - top[k + 1], y - top[k + 3], b - bottom[k + 1], b - bottom[k + 3])
      const last = Math.max(y - top[k + 1], y - top[k + 3], b - bottom[k + 1], b - bottom[k + 3])
      if (freeze) {
        const lock = Math.max(freeze(x, y, r, b), freeze(left, first, right, last))
        if (lock) return full && lock === 255
      }
      const target = mask(x, y, r, b)
      if (target !== mask(left, first, right, last)) return false
      if (target !== 255) return full && target === 0
    }
    cell(x, y, step, top, bottom, k)
    emitted = true
    return true
  })
  return emitted
}
