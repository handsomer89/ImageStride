import { Zlib, zlibSync } from 'fflate'
import { inspectOwnTiff, outputSrgbIcc, tiffHeader } from '../../../desktop/export-color.mjs'
import { checkDimensions, type Rgb16 } from './surface.ts'

export { outputSrgbIcc, type Rgb16 }

const littleEndian = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1
const invalid = () => new Error('编码失败，请减小输出尺寸后重试')

function checkRgb16({ width, height, data }: Rgb16) {
  checkDimensions(width, height)
  if (!(data instanceof Uint16Array) || data.length !== width * height * 3) throw invalid()
}

/** Tightly packed, oriented, output-referred sRGB (after the transfer function). */
export function encodeRgb16(image: Rgb16, format: 'png' | 'tiff'): Blob {
  checkRgb16(image)
  if (format === 'png') return png(image)
  if (format !== 'tiff') throw invalid()
  const { width, height, data } = image
  const header = tiffHeader(width, height)
  if (header.length + data.byteLength > 0xffffffff) throw invalid()
  if (littleEndian && data.buffer instanceof ArrayBuffer) {
    const pixels = new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
    return new Blob([header, pixels], { type: 'image/tiff' })
  }
  const parts: BlobPart[] = [header]
  for (let i = 0; i < data.length; i += 524288) {
    const chunk = new DataView(new ArrayBuffer(Math.min(524288, data.length - i) * 2))
    for (let j = 0; j < chunk.byteLength; j += 2) chunk.setUint16(j, data[i + j / 2], true)
    parts.push(new Blob([chunk]))
  }
  return new Blob(parts, { type: 'image/tiff' })
}

// Proofs can reuse the pixel storage in the encoded file. This intentionally
// accepts only the exact layout, profile and orientation produced above.
export function decodeOwnTiff(bytes: ArrayBuffer): Rgb16 {
  const info = inspectOwnTiff(new Uint8Array(bytes))
  if (!info) throw new Error('图像数据不完整或与文件格式不符')
  const { width, height, offset } = info
  checkDimensions(width, height)
  const data = new Uint16Array(bytes, offset)
  if (littleEndian) return { width, height, data }
  const view = new DataView(bytes, offset)
  const native = new Uint16Array(data.length)
  for (let i = 0; i < data.length; i++) native[i] = view.getUint16(i * 2, true)
  return { width, height, data: native }
}

const crcTable = Uint32Array.from({ length: 256 }, (_, i) => {
  for (let n = 0; n < 8; n++) i = (i >>> 1) ^ (i & 1 ? 0xedb88320 : 0)
  return i
})

const ascii = new TextEncoder()

export function pngCrc(bytes: Uint8Array, initial = 0) {
  let crc = ~initial
  for (let i = 0; i < bytes.length; i++) crc = (crc >>> 8) ^ crcTable[(crc ^ bytes[i]) & 255]
  return ~crc >>> 0
}

function pngChunk(name: string, data = new Uint8Array()) {
  const head = new Uint8Array(8)
  new DataView(head.buffer).setUint32(0, data.length)
  head.set(ascii.encode(name), 4)
  const end = new DataView(new ArrayBuffer(4))
  end.setUint32(0, pngCrc(data, pngCrc(head.subarray(4))))
  return new Blob([head, data, end])
}

function pngHeader({ width, height }: Rgb16): BlobPart[] {
  const header = new Uint8Array(13)
  const view = new DataView(header.buffer)
  view.setUint32(0, width)
  view.setUint32(4, height)
  header.set([16, 2], 8)
  const profile = zlibSync(outputSrgbIcc)
  const prefix = ascii.encode('ImageStride sRGB\0\0')
  const iccp = new Uint8Array(prefix.length + profile.length)
  iccp.set(prefix)
  iccp.set(profile, prefix.length)
  return [
    Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10),
    pngChunk('IHDR', header),
    pngChunk('iCCP', iccp),
  ]
}

function finishPng(parts: BlobPart[]) {
  parts.push(pngChunk('IEND'))
  return new Blob(parts, { type: 'image/png' })
}

// PNG Sub predicts the high and low bytes separately. Only a synchronous
// consumer can safely reuse the previous row group's storage.
function* pngRows({ width, height, data }: Rgb16, reuse: boolean) {
  const stride = width * 6 + 1
  const rows = Math.min(height, Math.floor(1024 * 1024 / stride))
  const shared = reuse ? new Uint8Array(rows * stride) : undefined
  for (let y = 0, i = 0; y < height; y += rows) {
    const count = Math.min(rows, height - y)
    const block = shared ?? new Uint8Array(count * stride)
    let at = 0
    for (let j = 0; j < count; j++) {
      block[at++] = 1
      for (let c = 0; c < 3; c++, i++) {
        block[at++] = data[i] >>> 8
        block[at++] = data[i]
      }
      for (const end = i + (width - 1) * 3; i < end; i++) {
        block[at++] = (data[i] >>> 8) - (data[i - 3] >>> 8)
        block[at++] = data[i] - data[i - 3]
      }
    }
    yield { bytes: block.subarray(0, at), last: y + count === height }
  }
}

function png(image: Rgb16) {
  const parts = pngHeader(image)
  const stream = new Zlib({ level: 1 }, (chunk) => parts.push(pngChunk('IDAT', chunk)))
  for (const { bytes, last } of pngRows(image, true)) stream.push(bytes, last)
  return finishPng(parts)
}

async function streamPng(image: Rgb16) {
  const parts = pngHeader(image)
  const headerLength = parts.length
  const deflate = new CompressionStream('deflate')
  const rows = pngRows(image, false)
  const input = new ReadableStream<Uint8Array<ArrayBuffer>>({
    pull(controller) {
      const next = rows.next()
      if (next.done) controller.close()
      else controller.enqueue(next.value.bytes)
    },
  }, { highWaterMark: 0 })

  // A host may emit very small fragments. Keep IDAT count bounded even on
  // noisy full-size frames. pngChunk snapshots its argument into a Blob.
  const block = new Uint8Array(256 * 1024)
  let used = 0
  await input.pipeThrough(deflate).pipeTo(new WritableStream({
    write(chunk) {
      for (let i = 0; i < chunk.length; ) {
        const count = Math.min(chunk.length - i, block.length - used)
        block.set(chunk.subarray(i, i + count), used)
        used += count
        i += count
        if (used === block.length) {
          parts.push(pngChunk('IDAT', block))
          used = 0
        }
      }
    },
  }))
  if (used) parts.push(pngChunk('IDAT', block.subarray(0, used)))
  if (parts.length === headerLength) throw invalid()
  return finishPng(parts)
}

/** Experimental worker path. The caller owns the frame until this settles. */
export async function encodePng16Stream(image: Rgb16): Promise<Blob> {
  checkRgb16(image)
  if (typeof CompressionStream === 'function') {
    try {
      return await streamPng(image)
    } catch {
      // User cancellation terminates this worker. Even an AbortError from
      // the host stream itself must retry RGB16 before automatic export can
      // fall back to a canvas. Discard every partial IDAT and start over.
    }
  }
  return png(image)
}

/** Only for an sRGB canvas JPEG. Include this step in JPEG byte-limit trials. */
export async function embedJpegSrgb(jpeg: Blob): Promise<Blob> {
  const bad = () => new Error('JPEG 编码失败，请重试')
  if (jpeg.type !== 'image/jpeg' || jpeg.size < 4) throw bad()
  // A canvas has no arbitrary user metadata. Read a bounded header, retain
  // JFIF/Exif ordering and remove any encoder-provided ICC fragments.
  const view = new DataView(await jpeg.slice(0, 256 * 1024).arrayBuffer())
  const tail = new DataView(await jpeg.slice(-2).arrayBuffer())
  if (view.getUint16(0) !== 0xffd8 || tail.getUint16(0) !== 0xffd9) throw bad()
  const signature = ascii.encode('ICC_PROFILE\0')
  const parts: BlobPart[] = [jpeg.slice(0, 2)]
  let insert = 1
  let frame = false
  for (let at = 2; at + 4 <= view.byteLength; ) {
    const tag = view.getUint16(at)
    const length = view.getUint16(at + 2)
    const end = at + 2 + length
    if (tag < 0xff01 || length < 2 || end > view.byteLength) throw bad()
    if (tag >= 0xffc0 && tag <= 0xffc2) {
      if (length !== 17 || view.getUint8(at + 4) !== 8 || view.getUint8(at + 9) !== 3) throw bad()
      frame = true
    }
    if (tag === 0xffda) {
      if (!frame || length < 8 || end >= jpeg.size - 2) throw bad()
      const app = new Uint8Array(18 + outputSrgbIcc.length)
      app.set([255, 226])
      new DataView(app.buffer).setUint16(2, app.length - 2)
      app.set(signature, 4)
      app.set([1, 1], 16)
      app.set(outputSrgbIcc, 18)
      parts.splice(insert, 0, app)
      parts.push(jpeg.slice(at))
      return new Blob(parts, { type: 'image/jpeg' })
    }
    const icc = tag === 0xffe2 && length >= 16 && signature.every((v, i) => view.getUint8(at + 4 + i) === v)
    if (!icc) parts.push(jpeg.slice(at, end))
    if (tag === 0xffe0 || tag === 0xffe1) insert = parts.length
    at = end
  }
  throw bad()
}
