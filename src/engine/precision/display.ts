import { makeProxy } from './proxy.ts'
import type { Rgb16 } from './surface.ts'

// Limit each RGBA scratch buffer to 4 MiB even for very wide panoramas.
export function stripHeight(width: number, height: number) {
  return Math.min(height, 128, Math.floor(1024 * 1024 / width))
}

// The sole 8-bit boundary for JPEG. The cache keeps the original RGB16
// surface so a later PNG/TIFF proof can still use every level.
export function displayCanvas({ width, height, data }: Rgb16) {
  const canvas = new OffscreenCanvas(width, height)
  const ctx = canvas.getContext('2d', { colorSpace: 'srgb' })
  if (!ctx) throw Error('编码失败，请减小输出尺寸后重试')
  const strip = ctx.createImageData(width, stripHeight(width, height))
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

// Display an existing RGB16 result. Downsampling, including in the proof
// viewer, always follows compositing and uses the same linear-light filter.
export function displayBitmap(image: Rgb16, edge = 0) {
  const reduced = edge && edge < Math.max(image.width, image.height)
    ? makeProxy({ ...image, transfer: 'srgb', scale: 1 }, edge) : image
  return displayCanvas(reduced).transferToImageBitmap()
}
