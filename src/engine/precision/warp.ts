import type { Edit } from '../../core/model.ts'
import { guardPasses, type GuardEdit } from '../guard/index.ts'
import { hasLighting } from '../lighting/settings.ts'
import { warpField } from '../liquify.ts'
import { hasPortrait, valuesFor } from '../portrait/settings.ts'
import { sculptField } from '../portrait/shape.ts'
import { bodyKeys, portraitDefaults, skinKeys, shapeKeys, type PortraitEdit, type PortraitPatch } from '../portrait/types.ts'
import type { Raster } from '../masks/raster.ts'
import type { Rgb16 } from './surface.ts'

const guardFields = new Set(['enabled', 'quality', 'strength', 'range', 'manual', 'automatic', 'matte', 'freeze'])
function singleChannel(map?: Raster) {
  return map?.planes === 1 && Number.isSafeInteger(map.w) && Number.isSafeInteger(map.h) &&
    map.w > 0 && map.h > 0 && map.w <= 1600 && map.h <= 1600 && typeof map.payload === 'string' && !!map.payload
}

// Validate structural metadata without decoding a matte on every UI change.
// contour()/alphaReader() validate its compressed data at render time.
export function supportsGuard(guard: GuardEdit) {
  return Object.keys(guard).every(k => guardFields.has(k)) && typeof guard.manual === 'boolean' &&
    Number.isFinite(guard.strength) && Number.isFinite(guard.range ?? 0) && singleChannel(guard.matte) &&
    (guard.freeze === undefined || singleChannel(guard.freeze))
}

const faceControls = new Set<string>([...shapeKeys, ...skinKeys])
const bodyControls = new Set<string>(bodyKeys)
const fields = new Set(['landmarks', 'values', 'people', 'bodies', 'manual'])

// Treat saved landmark coordinates as inputs, never as a substitute for a
// skin or repair pass. textureKeep alone only modifies existing skin effects.
function geometric(patch: PortraitPatch, face: boolean, body: boolean) {
  return !!patch && Object.entries(patch).every(([key, v]) => {
    if (!Object.hasOwn(portraitDefaults, key) || !Number.isFinite(v)) return false
    return !v || key === 'textureKeep' || (face && faceControls.has(key)) || (body && bodyControls.has(key))
  })
}

export function supportsPortrait(p: PortraitEdit) {
  const { faces, bodies } = p.landmarks ?? {}
  if (!Array.isArray(faces) || !Array.isArray(bodies) || !p.people || !p.bodies ||
    Object.keys(p).some(key => !fields.has(key)) ||
    !faces.every(row => Array.isArray(row) && row.length > 454) ||
    !bodies.every(row => Array.isArray(row) && row.length > 12)) return false
  if (faces.some((row, face) => row.length < 468 && skinKeys.some(k =>
    k !== 'textureKeep' && (p.people[face]?.[k] ?? p.values[k])))) return false
  return geometric(p.values, !!faces.length, !!bodies.length) &&
    Object.entries(p.people).every(([id, patch]) => Object.hasOwn(faces, id) && !!faces[Number(id)] && geometric(patch, true, false)) &&
    Object.entries(p.bodies).every(([id, patch]) => Object.hasOwn(bodies, id) && !!bodies[Number(id)] && geometric(patch, false, true))
}

function portraitField(width: number, height: number, p?: PortraitEdit) {
  if (!p || !hasPortrait(p)) return
  // Unedited neighbours must participate in the overlap protection too.
  const faces = p.landmarks.faces.map((points, face) => ({ points, params: valuesFor(p, { face }) }))
  const bodies = p.landmarks.bodies.map((points, body) => ({ points, params: valuesFor(p, { body }) }))
  return sculptField(width, height, faces, bodies)
}

// Opaque RGB16 uses the same clamped bilinear taps as sculpt()/liquify().
// Only the intermediate between two separate warps is stored as integer RGB.
function sample(source: Rgb16, x: number, y: number, dst: Uint16Array | Float32Array | Float64Array, i: number, packed: boolean) {
  const { data, width, height } = source
  x = Math.min(width - 1, Math.max(0, x))
  y = Math.min(height - 1, Math.max(0, y))
  const ix = Math.floor(x), iy = Math.floor(y)
  const u = x - ix, v = y - iy
  const left = (iy * width + ix) * 3, right = ix + 1 < width ? left + 3 : left
  const row = iy + 1 < height ? width * 3 : 0
  for (let c = 0; c < 3; c++) {
    const a = left + c, b = right + c
    const top = data[a] + u * (data[b] - data[a])
    const bottom = data[a + row] + u * (data[b + row] - data[a + row])
    const value = top + v * (bottom - top)
    dst[i + c] = packed ? Math.round(value) : value / 257
  }
}

type Buffer = Uint16Array | Float32Array
type WarpedSample = (pixel: number, sx: number, sy: number, dst: Buffer, i: number) => void
const blockSize = 256
const blockOffset = (pixel: number) => 3 * (pixel - pixel % blockSize)

function guardSamples(source: Rgb16, guard: GuardEdit, combined: boolean, edit: Edit) {
  // Adapt virtual RGBA offsets to opaque RGB16. For the second pass keep
  // original samples only for blocks touched by the first displacement.
  let original: Map<number, Uint16Array> | undefined
  const channel = (src: Rgb16, i: number) => (i & 3) === 3 ? 255 : src.data[(i >>> 2) * 3 + (i & 3)] / 257
  const plate = {
    width: source.width, height: source.height,
    read(i: number) {
      if (!original || (i & 3) === 3) return channel(source, i)
      const pixel = i >>> 2
      const start = blockOffset(pixel)
      const block = original.get(start)
      return block ? block[pixel * 3 + (i & 3) - start] / 257 : channel(source, i)
    },
  }
  const passes = guardPasses(plate, guard, combined, channel, (src, dst, i, x, y) => {
    sample(src, x, y, dst, i, false)
    dst[i + 3] = 255
  }, new Float64Array(4), (hasLighting(edit.lighting) || edit.lens?.enabled) ? undefined : edit.background)
  const pixel = new Float64Array(4)
  function wrap(pass: typeof passes.portrait): WarpedSample {
    return (p, x, y, dst, i) => {
      // Frozen pixels and protected background leave the destination intact.
      pixel[3] = 0
      pass(source, pixel, p * 4, x, y, 0)
      if (!pixel[3]) return
      for (let c = 0; c < 3; c++) {
        const value = Math.max(0, Math.min(255, pixel[c]))
        dst[i + c] = dst instanceof Uint16Array ? Math.round(value * 257) : value
      }
    }
  }
  return {
    portrait: wrap(passes.portrait),
    manual: passes.manual && wrap(passes.manual),
    preserve(blocks: Map<number, Uint16Array>) { original = blocks },
  }
}

// A long manual stroke can pull from anywhere in the portrait. Keep the
// first pass immutable until all its taps have been read, then merge just
// the affected RGB16 blocks back into the private graded source.
function applyPortrait(
  source: Rgb16,
  trace: NonNullable<ReturnType<typeof sculptField>>,
  guard?: ReturnType<typeof guardSamples>,
) {
  const blocks = new Map<number, Uint16Array>()
  trace(0, source.height, (pixel, sx, sy) => {
    const first = blockOffset(pixel)
    let data = blocks.get(first)
    if (!data) {
      data = source.data.slice(first, first + blockSize * 3)
      blocks.set(first, data)
    }
    if (guard) guard.portrait(pixel, sx, sy, data, pixel * 3 - first)
    else sample(source, sx, sy, data, pixel * 3 - first, true)
  })
  if (guard?.manual) {
    const scratch = new Uint16Array(blockSize * 3)
    for (const [offset, data] of blocks) {
      scratch.set(data)
      data.set(source.data.subarray(offset, offset + data.length))
      source.data.set(scratch.subarray(0, data.length), offset)
    }
    guard.preserve(blocks)
  } else {
    for (const [offset, data] of blocks) source.data.set(data, offset)
  }
}

export function prepareWarp(width: number, height: number, edit: Edit) {
  const portrait = portraitField(width, height, edit.portrait)
  const manual = warpField(width, height, edit.warps)
  const trace = manual ?? portrait
  if (!trace) return
  return (data: Uint16Array, tile: Float32Array) => {
    const source = { data, width, height }
    const landmarks = edit.portrait?.landmarks
    const subjects = !!(landmarks?.faces.length || landmarks?.bodies.length)
    const guard = edit.guard?.enabled && edit.guard.strength > 0 && (portrait || edit.guard.manual)
      ? guardSamples(source, edit.guard, subjects && !!manual, edit) : undefined
    if (portrait && manual) applyPortrait(source, portrait, guard)
    const guarded = manual ? guard?.manual : guard?.portrait
    return (start: number, end: number) => {
      const first = start * width * 3
      for (let i = 0; i < (end - start) * width * 3; i++) tile[i] = data[first + i] / 257
      if (guarded) trace(start, end, (pixel, sx, sy) => guarded(pixel, sx, sy, tile, pixel * 3 - first))
      else trace(start, end, (pixel, sx, sy) => sample(source, sx, sy, tile, pixel * 3 - first, false))
    }
  }
}
