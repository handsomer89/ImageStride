import { unit } from './mask.ts'
import { unpack, type Raster } from '../masks/raster.ts'

export type ReadAlpha = (x: number, y: number) => number

// Map the full-resolution pixel centre to a floating-point matte coordinate.
// Shape and liquify pass fractional addresses, including just outside the image.
export function alphaReader(map: Raster, width: number, height: number, bytes = unpack(map)): ReadAlpha {
  if (map.planes !== 1) throw Error('需要单通道蒙版')
  const { w, h } = map
  const sx = w / width,
    sy = h / height
  return (x, y) => {
    const u = Math.max(0, Math.min(w - 1, (x + 0.5) * sx - 0.5))
    const v = Math.max(0, Math.min(h - 1, (y + 0.5) * sy - 0.5))
    const ix = u | 0,
      iy = v | 0
    const a = iy * w + ix
    const b = ix < w - 1 ? a + 1 : a
    const delta = iy < h - 1 ? w : 0
    const top = bytes[a] + (bytes[b] - bytes[a]) * (u - ix)
    const bottom = bytes[a + delta] + (bytes[b + delta] - bytes[a + delta]) * (u - ix)
    return (top + (bottom - top) * (v - iy)) / 255
  }
}

// Guard math uses RGBA channel offsets in the 0…255 domain. A packed
// surface can provide fractional channel values without a full RGBA copy.
export type GuardPlate = ImageData | { width: number; height: number; read: (i: number) => number; byte?: boolean }
export function fractional(input: GuardPlate) {
  return 'read' in input && !input.byte
}
export function plateReader(input: GuardPlate) {
  return 'read' in input ? input.read : (i: number) => input.data[i]
}

export function coverageFor(input: GuardPlate, map: Raster, data: Uint8Array, refine: boolean): ReadAlpha {
  const { width, height } = input
  const pixels = plateReader(input)
  const raw = alphaReader(map, width, height, data)
  const stepX = width / map.w,
    stepY = height / map.h
  const guide = refine && Math.max(stepX, stepY) > 1.15
  // For uncertain, upscaled boundaries compare the pixel to nearby reliable
  // foreground and background colours. Reject a colour that cannot lie on
  // their mixing line (e.g. an unrelated shirt stripe or an earring).
  function refineAt(x: number, y: number, a: number) {
    const dx = raw(x + stepX, y) - raw(x - stepX, y)
    const dy = raw(x, y + stepY) - raw(x, y - stepY)
    const len = Math.hypot(dx, dy)
    if (len < 0.25) return a
    const xstep = (dx * stepX * 2.2) / len
    const ystep = (dy * stepY * 2.2) / len
    const fx = Math.round(x + xstep),
      fy = Math.round(y + ystep)
    const bx = Math.round(x - xstep),
      by = Math.round(y - ystep)
    if (
      fx < 0 ||
      fy < 0 ||
      fx >= width ||
      fy >= height ||
      bx < 0 ||
      by < 0 ||
      bx >= width ||
      by >= height ||
      raw(fx, fy) < 0.9 ||
      raw(bx, by) > 0.1
    )
      return a
    const f = 4 * (fy * width + fx),
      b = 4 * (by * width + bx)
    const i = 4 * (Math.round(y) * width + Math.round(x))
    if (pixels(i + 3) !== 255 || pixels(f + 3) !== 255 || pixels(b + 3) !== 255) return a
    const dr = pixels(f) - pixels(b),
      dg = pixels(f + 1) - pixels(b + 1),
      db = pixels(f + 2) - pixels(b + 2)
    const norm = dr * dr + dg * dg + db * db
    if (norm < 900) return a
    const r = pixels(i) - pixels(b),
      g = pixels(i + 1) - pixels(b + 1),
      blue = pixels(i + 2) - pixels(b + 2)
    const t = unit((r * dr + g * dg + blue * db) / norm)
    const residual = (r - t * dr) ** 2 + (g - t * dg) ** 2 + (blue - t * db) ** 2
    const trust = unit((norm - 900) / 3200) * unit(1 - residual / 1600)
    return a + (t - a) * trust
  }
  // A fractional lookup and the four colour taps revisit the same pixels.
  // Keep a bounded 128 × 32 rolling cache for local mesh/brush traversal,
  // never a full-resolution alpha layer. Keys prevent distant probes from
  // reading stale values in a reused slot.
  const keys = new Uint32Array(guide ? 4096 : 0)
  const values = new Float64Array(keys.length)
  function refinePixel(x: number, y: number) {
    const slot = ((y & 31) << 7) + (x & 127)
    const key = y * width + x + 1
    if (keys[slot] === key) return values[slot]
    const a = raw(x, y)
    const result = a <= 0.012 ? 0 : a >= 0.988 ? 1 : refineAt(x, y, a)
    keys[slot] = key
    values[slot] = result
    return result
  }
  return (x, y) => {
    if (guide && Number.isInteger(x) && Number.isInteger(y))
      return refinePixel(Math.max(0, Math.min(width - 1, x)), Math.max(0, Math.min(height - 1, y)))
    const a = raw(x, y)
    if (a <= 0.012) return 0
    if (a >= 0.988) return 1
    if (!guide) return a
    x = Math.max(0, Math.min(width - 1, x))
    y = Math.max(0, Math.min(height - 1, y))
    const ix = x | 0,
      iy = y | 0
    const right = Math.min(ix + 1, width - 1),
      bottom = Math.min(iy + 1, height - 1)
    const u = x - ix,
      v = y - iy
    return (
      (1 - v) * ((1 - u) * refinePixel(ix, iy) + u * refinePixel(right, iy)) +
      v * ((1 - u) * refinePixel(ix, bottom) + u * refinePixel(right, bottom))
    )
  }
}

// When a manual stroke follows automatic shaping it must see the already moved
// outline. Record only changed coverage tiles; a 24 MP background is never
// copied in full just to carry its matte between the two warp passes.
export function movedContour(width: number, height: number, base: ReadAlpha) {
  const columns = Math.ceil(width / 64)
  const tiles = new Array<Uint16Array | undefined>(columns * Math.ceil(height / 64))
  function remember(x: number, y: number, a: number) {
    const index = (y >> 6) * columns + (x >> 6)
    const tile = (tiles[index] ??= new Uint16Array(4096))
    tile[(y & 63) * 64 + (x & 63)] = 1 + Math.round(a * 65534)
  }
  function at(x: number, y: number) {
    const tile = tiles[(y >> 6) * columns + (x >> 6)]
    const value = tile?.[(y & 63) * 64 + (x & 63)]
    return value ? (value - 1) / 65534 : base(x, y)
  }
  function sample(x: number, y: number) {
    x = Math.max(0, Math.min(width - 1, x))
    y = Math.max(0, Math.min(height - 1, y))
    if (Number.isInteger(x) && Number.isInteger(y)) return at(x, y)
    const ix = x | 0,
      iy = y | 0
    const right = Math.min(ix + 1, width - 1),
      bottom = Math.min(iy + 1, height - 1)
    const u = x - ix,
      v = y - iy
    return (
      (1 - v) * ((1 - u) * at(ix, iy) + u * at(right, iy)) +
      v * ((1 - u) * at(ix, bottom) + u * at(right, bottom))
    )
  }
  return { remember, sample }
}
