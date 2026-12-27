export type PresetPreview = { before: string; after: string }
export const previewEdgeLimit = 640
export const previewByteLimit = 192 * 1024
const jpeg = 'data:image/jpeg;base64,'
const webp = 'data:image/webp;base64,'

// Imported WebP thumbnails must be simple, opaque VP8 stills. A local canvas
// may wrap that same bitstream in VP8X + ICCP, so unwrap only known metadata,
// with matching flags and canvas size. Never carry any extra chunk through.
function inspectWebP(data: string, url: string, strip: boolean) {
  const byte = (i: number) => data.charCodeAt(i)
  const u16 = (i: number) => byte(i) + byte(i + 1) * 256
  const u24 = (i: number) => u16(i) + byte(i + 2) * 65536
  const u32 = (i: number) => u24(i) + byte(i + 3) * 16777216
  if (!data.startsWith('RIFF') || !data.startsWith('WEBP', 8) || u32(4) !== data.length - 8) return

  let offset = 12
  function chunk(tag: string) {
    if (offset + 8 > data.length || !data.startsWith(tag, offset)) return
    const size = u32(offset + 4)
    const start = offset + 8
    const end = start + size
    if (!size || end > data.length || ((size & 1) && byte(end) !== 0)) return
    offset = end + (size & 1)
    return { start, end }
  }

  let flags = 0
  let canvasWidth = 0, canvasHeight = 0
  if (data.startsWith('VP8X', offset)) {
    if (!strip) return
    const header = chunk('VP8X')
    if (!header || header.end - header.start !== 10) return
    flags = u32(header.start)
    if (!flags || flags & ~0x2c) return // Only ICC, EXIF and XMP. No alpha, animation or reserved bits.
    canvasWidth = 1 + u24(header.start + 4)
    canvasHeight = 1 + u24(header.start + 7)
    if ((flags & 0x20) && !chunk('ICCP')) return
  }

  const frameOffset = offset
  const frame = chunk('VP8 ')
  if (!frame) return
  const frameEnd = offset
  if ((flags & 0x08) && !chunk('EXIF')) return
  if ((flags & 0x04) && !chunk('XMP ')) return
  if (offset !== data.length) return

  // RFC 6386 §9.1. A displayed keyframe, versions 0–3, no scaling.
  const { start, end } = frame
  const tag = u24(start)
  if ((tag & 0x19) !== 0x10 || !data.startsWith('\x9d\x01\x2a', start + 3)) return
  const width = u16(start + 6), height = u16(start + 8)
  if (!width || !height || Math.max(width, height) > previewEdgeLimit) return
  if (flags && (width !== canvasWidth || height !== canvasHeight)) return
  // Both libwebp partitions must be present and zero-terminated. Actual
  // entropy decoding stays with the browser, just as it does for JPEG.
  const control = start + 10
  const split = control + (tag >>> 5)
  if (split < control + 6 || split > end - 2 || byte(control) & 0xc0) return
  if (byte(split - 1) || byte(end - 1) || !/[^\0]/.test(data.slice(control, split))) return

  if (flags) {
    const length = frameEnd - frameOffset + 4
    const size = String.fromCharCode(length & 255, (length >>> 8) & 255, length >>> 16, 0)
    data = 'RIFF' + size + 'WEBP' + data.slice(frameOffset, frameEnd)
    url = webp + btoa(data)
  }
  return { url, width, height, bytes: data.length }
}

function inspect(url: string, strip: boolean) {
  const prefix = url.startsWith(webp) ? webp : jpeg
  if (!url.startsWith(prefix)) return
  const encoded = url.slice(prefix.length)
  let data: string
  try {
    data = atob(encoded)
  } catch {
    return
  }
  if (btoa(data) !== encoded) return
  if (prefix === webp) return inspectWebP(data, url, strip)
  // Read every JPEG segment, including those between progressive scans.
  if (!data.startsWith('\xff\xd8')) return
  const byte = (i: number) => data.charCodeAt(i)
  const word = (i: number) => (byte(i) << 8) | byte(i + 1)
  let width = 0, height = 0, components = 0
  let quantization = false, huffman = false, scanned = false
  let start = 0, offset = 2
  const parts: string[] = []
  while (offset < data.length) {
    const marker = offset
    if (byte(offset++) !== 0xff) return
    while (byte(offset) === 0xff) offset++
    const tag = byte(offset++)
    if (tag === 0xd9) {
      if (!scanned || offset !== data.length) return
      if (start) {
        parts.push(data.slice(start))
        data = parts.join('')
        url = prefix + btoa(data)
      }
      return { url, width, height, bytes: data.length }
    }
    const length = word(offset)
    const end = offset + length
    if (length < 2 || end > data.length) return
    if (tag === 0xc0 || tag === 0xc2) {
      if (components || byte(offset + 2) !== 8) return
      height = word(offset + 3)
      width = word(offset + 5)
      components = byte(offset + 7)
      if (!width || !height || Math.max(width, height) > previewEdgeLimit) return
      if ((components !== 1 && components !== 3) || length !== 8 + 3 * components) return
    } else if (tag === 0xdb) {
      if (length < 67) return
      quantization = true
    } else if (tag === 0xc4) {
      if (length < 20) return
      huffman = true
    } else if (tag === 0xdd) {
      if (length !== 4) return
    } else if (tag === 0xda) {
      const count = byte(offset + 2)
      if (!quantization || !huffman || !count || count > components || length !== 6 + 2 * count) return
      // Within compressed data ff00 denotes a literal ff, and restart
      // markers have no length. Stop at the next real marker.
      offset = end
      while (offset < data.length) {
        if (byte(offset) !== 0xff) offset++
        else {
          const next = byte(offset + 1)
          if (next !== 0 && (next < 0xd0 || next > 0xd7)) break
          offset += 2
        }
      }
      if (offset === end) return
      scanned = true
      continue
    } else if ((tag >= 0xe0 && tag <= 0xef) || tag === 0xfe) {
      // A plain JFIF header is fine. Never carry EXIF, XMP, comments,
      // embedded thumbnails or a canvas encoder's optional ICC profile.
      const jfif = tag === 0xe0 && length === 16 && data.startsWith('JFIF\0', offset + 2) && !word(end - 2)
      if (!jfif) {
        if (!strip) return
        parts.push(data.slice(start, marker))
        start = end
      }
    } else return
    offset = end
  }
}

function pair(before: unknown, after: unknown, strip: boolean) {
  if (typeof before !== 'string' || typeof after !== 'string') return
  // Two independently padded base64 strings can need one extra quartet.
  if (before.length + after.length > 2 * jpeg.length + 4 * Math.ceil(previewByteLimit / 3) + 4) return
  const a = inspect(before, strip)
  if (!a) return
  const b = inspect(after, strip)
  if (!b || a.bytes + b.bytes > previewByteLimit || a.width !== b.width || a.height !== b.height) return
  return { before: a.url, after: b.url }
}

/** Only pass freshly encoded local thumbnails, never original photo bytes. */
export function makePreview(before: string, after: string): PresetPreview | undefined {
  return pair(before, after, true)
}

export function validPreview(value: unknown): value is PresetPreview {
  if (!value || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype) return false
  if (Object.keys(value).length !== 2 || !Object.hasOwn(value, 'before') || !Object.hasOwn(value, 'after'))
    return false
  const { before, after } = value as PresetPreview
  return !!pair(before, after, false)
}
