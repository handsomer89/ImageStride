import type { Crop, Edit } from '../../core/model.ts'
import { sameEdit } from '../../core/equality.ts'
import { guardPasses } from '../guard/index.ts'
import { valuesFor } from './settings.ts'
import { sampleWarp, sculptField } from './shape.ts'
import { hasShape, warpBaseKey } from './warpBase.ts'

// Reuse an already inspected, unwarped plate only when no later operation
// could have altered the pixels we are about to sample.
export function canShapeWindow(base: Edit, next: Edit) {
  const clean = (e: Edit) => !e.warps.length && !e.spots.length &&
    !e.healing?.length && !e.layers?.length && !e.finish && !e.background && !e.crop
  if (!clean(base) || !clean(next) || hasShape(base) || !next.portrait || !hasShape(next, true)) return false
  // A first slider move can also save the detected points for the first
  // time. They must not activate any landmark-dependent upstream effect.
  if (!base.portrait) {
    if (base.repair || base.garment || base.lighting) return false
    base = { ...base, portrait: {
      landmarks: next.portrait.landmarks, values: {}, manual: [], people: {}, bodies: {},
    } }
  }
  return sameEdit(warpBaseKey(base), warpBaseKey(next))
}

// Sample in native coordinates. Donors for the guard can be well outside
// the viewport. Read small blocks with a one-pixel bilinear halo on demand,
// without copying the complete inspection frame.
export function windowSampler(
  width: number, height: number, g: Edit['guard'],
  readBlock: (x: number, y: number, w: number, h: number) => ImageData,
) {
  const step = 128
  const blocks = new Map<number, ImageData>()
  function block(x: number, y: number) {
    const key = y * width + x
    let tile = blocks.get(key)
    if (!tile) {
      tile = readBlock(x, y, Math.min(step + 1, width - x), Math.min(step + 1, height - y))
      if ((blocks.size + 1) * (step + 1) ** 2 * 4 > 8 * 1024 ** 2) blocks.delete(blocks.keys().next().value!)
      blocks.set(key, tile)
    }
    return tile
  }
  let last = -1, at = 0, data: Uint8ClampedArray
  const read = (i: number) => {
    const start = i - i % 4
    if (last === start) return data[at + i % 4]
    last = start
    const x = (i >>> 2) % width, y = Math.floor((i >>> 2) / width)
    const left = x - x % step, top = y - y % step
    const tile = block(left, top)
    at = 4 * ((y - top) * tile.width + x - left)
    data = tile.data
    return data[at + i % 4]
  }
  function sample(_: null, out: Uint8ClampedArray, i: number, x: number, y: number) {
    const left = Math.max(0, Math.floor(Math.min(width - 1, x) / step) * step)
    const top = Math.max(0, Math.floor(Math.min(height - 1, y) / step) * step)
    sampleWarp(block(left, top), out, i, x - left, y - top)
  }
  const guarded = g?.enabled && g.strength > 0 && guardPasses(
    { width, height, read, byte: true }, g, false, (_: null, i) => read(i), sample, new Uint8ClampedArray(4),
    undefined, true,
  ).portrait
  return function* shapeWindow(view: Crop, edit: Edit, dst: ImageData) {
    const p = edit.portrait!
    const trace = sculptField(width, height,
      p.landmarks.faces.map((points, face) => ({ points, params: valuesFor(p, { face }) })),
      p.landmarks.bodies.map((points, body) => ({ points, params: valuesFor(p, { body }) })))
    if (!trace) return
    const paint = (pixel: number, sx: number, sy: number) => {
      const x = pixel % width - view.x, y = Math.floor(pixel / width) - view.y
      const out = 4 * (y * view.w + x)
      if (guarded) guarded(null, dst.data, 4 * pixel, sx, sy, out)
      else sample(null, dst.data, out, sx, sy)
    }
    const end = view.y + view.h
    for (let top = view.y; top < end; top += 16) {
      trace(top, Math.min(top + 16, end), paint, view.x, view.x + view.w)
      yield
    }
  }
}
