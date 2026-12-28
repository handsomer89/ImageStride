import { tiffHeader } from '../../../desktop/export-color.mjs'
import { checkDimensions, type Rgb16 } from './surface.ts'

// The sole 8-bit boundary for JPEG. The cache keeps the original RGB16
// surface so a later PNG/TIFF proof can still use every level.
export function displayCanvas({ width, height, data }: Rgb16) {
  const canvas = new OffscreenCanvas(width, height)
  const ctx = canvas.getContext('2d', { colorSpace: 'srgb' })
  if (!ctx) throw Error('编码失败，请减小输出尺寸后重试')
  const rows = Math.max(1, Math.floor(1024 * 1024 / (width * 4)))
  const strip = ctx.createImageData(width, Math.min(height, rows))
  const out = strip.data
  for (let start = 0, i = 0; start < height; start += strip.height) {
    const end = width * Math.min(strip.height, height - start) * 4
    for (let dst = 0; dst < end; dst += 4) {
      out[dst] = data[i++] / 257
      out[dst + 1] = data[i++] / 257
      out[dst + 2] = data[i++] / 257
      out[dst + 3] = 255
    }
    ctx.putImageData(strip, 0, start)
  }
  return canvas
}

// Chromium cannot decode TIFF. Read our actual, uncompressed proof in
// bounded strips. For thumbnails skip unsampled rows instead of duplicating
// hundreds of megabytes of pixels on the UI thread.
export async function proofBitmap(
  { blob, width, height }: { blob: Blob; width: number; height: number },
  signal: AbortSignal,
  options?: ImageBitmapOptions,
) {
  if (blob.type !== 'image/tiff') return createImageBitmap(blob, options)
  checkDimensions(width, height)
  const header = tiffHeader(width, height)
  const head = new Uint8Array(await blob.slice(0, header.length).arrayBuffer())
  if (header.length + width * height * 6 !== blob.size || !header.every((v, i) => head[i] === v))
    throw Error('图像数据不完整或与文件格式不符')
  signal.throwIfAborted()
  const w = options?.resizeWidth ?? width, h = options?.resizeHeight ?? height
  const canvas = new OffscreenCanvas(w, h)
  const ctx = canvas.getContext('2d', { colorSpace: 'srgb' })
  if (!ctx) throw Error('编码失败，请减小输出尺寸后重试')
  const stride = width * 6
  const rows = Math.max(1, Math.floor(1024 * 1024 / stride))
  const strip = ctx.createImageData(w, Math.min(rows, h))
  const out = strip.data
  const sample = (pos: number, src: number, dst: number) => Math.floor((pos + 0.5) * src / dst)
  const columns = Uint32Array.from({ length: w }, (_, x) => 6 * sample(x, width, w))
  for (let y = 0; y < h; y += rows) {
    const count = Math.min(h - y, rows)
    const start = header.length + y * stride
    const pixels = h === height
      ? blob.slice(start, start + count * stride)
      : new Blob(Array.from({ length: count }, (_, i) => {
          const at = header.length + sample(y + i, height, h) * stride
          return blob.slice(at, at + stride)
        }))
    const view = new DataView(await pixels.arrayBuffer())
    signal.throwIfAborted()
    for (let row = 0, dst = 0; row < count; row++) {
      for (let x = 0; x < w; x++) {
        const at = row * stride + columns[x]
        out[dst++] = view.getUint16(at, true) / 257
        out[dst++] = view.getUint16(at + 2, true) / 257
        out[dst++] = view.getUint16(at + 4, true) / 257
        out[dst++] = 255
      }
    }
    ctx.putImageData(strip, 0, y)
  }
  return canvas.transferToImageBitmap()
}
