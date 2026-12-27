// Validate the encoded dimensions *before* starting the browser decoder.
// A tiny compressed file can otherwise expand into an enormous canvas.
// Match the native layer store. 256 MiB also leaves room for PNG framing
// around an incompressible 64 MP, four-byte-per-pixel camera export.
export const maxBackgroundBytes = 256 * 1024 * 1024
const maxPixels = 64_000_000
const maxEdge = 16384

export function checkBackgroundSize(bytes: number) {
  if (!Number.isSafeInteger(bytes) || bytes <= 0) throw Error('背景照片为空')
  if (bytes > maxBackgroundBytes) throw Error('背景照片不能超过 256 MiB')
}

export function backgroundSize(width: number, height: number) {
  if (
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    width < 1 ||
    height < 1 ||
    width > maxEdge ||
    height > maxEdge ||
    width * height > maxPixels
  )
    throw Error('背景照片最长边不能超过 16384 像素，面积不能超过 6400 万像素')
  const scale = Math.min(1, 1600 / Math.max(width, height))
  return { w: Math.max(1, Math.round(width * scale)), h: Math.max(1, Math.round(height * scale)) }
}

function invalid(): never {
  throw Error('请选择有效的 PNG、JPEG 或 WebP 静态背景照片')
}
function checked(type: string, width: number, height: number) {
  backgroundSize(width, height)
  return { type, width, height }
}

function jpeg(v: DataView) {
  // EXIF, ICC and other metadata blocks can precede a baseline/progressive SOF.
  let at = 2
  while (at < v.byteLength) {
    if (v.getUint8(at++) !== 255) return invalid()
    while (at < v.byteLength && v.getUint8(at) === 255) at++
    if (at + 3 > v.byteLength) return invalid()
    const code = v.getUint8(at++)
    if (code === 0xd9 || code === 0xda || code === 0) return invalid()
    if (code === 1 || (code >= 0xd0 && code <= 0xd7)) continue
    const length = v.getUint16(at)
    if (length < 2 || at + length > v.byteLength) return invalid()
    if (code >= 0xc0 && code <= 0xcf && code !== 0xc4 && code !== 0xc8 && code !== 0xcc) {
      if (length < 8) return invalid()
      return checked('image/jpeg', v.getUint16(at + 5), v.getUint16(at + 3))
    }
    at += length
  }
  return invalid()
}

function png(v: DataView) {
  if (v.byteLength < 33 || v.getUint32(8) !== 13 || v.getUint32(12) !== 0x49484452) return invalid()
  const info = checked('image/png', v.getUint32(16), v.getUint32(20))
  for (let at = 33; at + 12 <= v.byteLength; ) {
    const length = v.getUint32(at),
      type = v.getUint32(at + 4)
    at += length + 12
    if (at > v.byteLength || type === 0x6163544c) return invalid() // acTL
    if (type === 0x49444154) return info // IDAT
  }
  return invalid()
}

function webp(v: DataView) {
  const end = v.getUint32(4, true) + 8
  if (end !== v.byteLength) return invalid()
  const size = (at: number) => 1 + v.getUint16(at, true) + (v.getUint8(at + 2) << 16)
  let extended: ReturnType<typeof checked> | undefined
  for (let at = 12; at + 8 <= end; ) {
    const type = v.getUint32(at)
    const length = v.getUint32(at + 4, true)
    const body = at + 8
    at = body + length + (length & 1)
    if (at > end) return invalid()
    if (type === 0x56503858) {
      // VP8X
      if (extended || length !== 10 || v.getUint8(body) & 2) return invalid()
      extended = checked('image/webp', size(body + 4), size(body + 7))
      continue
    }
    let frame
    if (type === 0x56503820) {
      // VP8 lossy
      if (length < 10 || v.getUint16(body + 3) !== 0x9d01 || v.getUint8(body + 5) !== 0x2a) return invalid()
      frame = checked(
        'image/webp',
        v.getUint16(body + 6, true) & 0x3fff,
        v.getUint16(body + 8, true) & 0x3fff,
      )
    } else if (type === 0x5650384c) {
      // VP8L lossless
      if (length < 5 || v.getUint8(body) !== 0x2f) return invalid()
      const bits = v.getUint32(body + 1, true)
      frame = checked('image/webp', 1 + (bits & 0x3fff), 1 + ((bits >>> 14) & 0x3fff))
    } else continue
    if (extended && (frame.width !== extended.width || frame.height !== extended.height)) return invalid()
    return frame
  }
  return invalid()
}

export function inspectBackground(buffer: ArrayBuffer) {
  checkBackgroundSize(buffer.byteLength)
  const view = new DataView(buffer)
  if (view.byteLength < 12) return invalid()
  if (view.getUint16(0) === 0xffd8) return jpeg(view)
  if (view.getUint32(0) === 0x89504e47 && view.getUint32(4) === 0x0d0a1a0a) return png(view)
  if (view.getUint32(0) === 0x52494646 && view.getUint32(8) === 0x57454250) return webp(view)
  return invalid()
}
