import { deflateSync, inflateSync } from 'fflate'

// Store small planar maps and colour deltas rather than a flattened photograph.
// Pixel centres are normalized to the full, oriented image, before crop/warp.
export type Raster = { w: number; h: number; planes: number; payload: string }
const cache = new WeakMap<Raster, Uint8Array>()
function encode(data: Uint8Array) {
  let s = ''
  for (let i = 0; i < data.length; i += 8192) s += String.fromCharCode(...data.subarray(i, i + 8192))
  return btoa(s)
}
function check(w: number, h: number, planes: number) {
  if (
    ![w, h, planes].every(Number.isSafeInteger) ||
    w < 1 ||
    h < 1 ||
    w > 1600 ||
    h > 1600 ||
    planes < 1 ||
    planes > 6
  )
    throw Error('局部调整数据范围无效')
}
export function pack(w: number, h: number, planes: number, data: Uint8Array) {
  check(w, h, planes)
  if (data.length !== w * h * planes) throw Error('蒙版尺寸不匹配')
  return { w, h, planes, payload: encode(deflateSync(data, { level: 3 })) }
}
export function unpack(map: Raster) {
  const previous = cache.get(map)
  if (previous) return previous
  const { w, h, planes, payload } = map
  check(w, h, planes)
  const size = w * h * planes
  if (payload.length > size * 2 + 256) throw Error('蒙版长度无效')
  const stream = atob(payload)
  const bytes = new Uint8Array(stream.length)
  for (let i = 0; i < stream.length; i++) bytes[i] = stream.charCodeAt(i)
  const result = inflateSync(bytes, { out: new Uint8Array(size + 1) })
  if (result.length !== size) throw Error('蒙版内容不完整')
  cache.set(map, result)
  return result
}
export function transformMap(map: Raster, rotate: boolean) {
  const { w, h, planes } = map,
    n = w * h
  const src = unpack(map),
    dst = new Uint8Array(src.length)
  for (let p = 0; p < planes; p++) {
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const j = rotate ? x * h + (h - 1 - y) : y * w + (w - 1 - x)
        dst[p * n + j] = src[p * n + y * w + x]
      }
  }
  return pack(rotate ? h : w, rotate ? w : h, planes, dst)
}

// Precompute the horizontal weights for a raster mapped onto a canvas region.
export function sampleMap(data: Uint8Array, w: number, h: number, width: number, height: number) {
  const col = new Uint16Array(width),
    col2 = new Uint16Array(width),
    mix = new Float32Array(width)
  for (let x = 0; x < width; x++) {
    const u = Math.max(0, Math.min(w - 1, ((x + 0.5) * w) / width - 0.5))
    col[x] = u | 0
    col2[x] = Math.min(w - 1, col[x] + 1)
    mix[x] = u - col[x]
  }
  return (x: number, y: number, offset = 0) => {
    const v = Math.max(0, Math.min(h - 1, ((y + 0.5) * h) / height - 0.5))
    const row = v | 0,
      dy = v - row
    const a = row * w + offset,
      b = Math.min(h - 1, row + 1) * w + offset
    const left = col[x],
      right = col2[x],
      dx = mix[x]
    const top = data[a + left] + (data[a + right] - data[a + left]) * dx
    const bottom = data[b + left] + (data[b + right] - data[b + left]) * dx
    return top + (bottom - top) * dy
  }
}
