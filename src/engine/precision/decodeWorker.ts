import { sourceBitmap } from '../sourcePixels.ts'
import type { Decode } from './decode'
import { displayBitmap, stripHeight } from './display.ts'
import { decodeOwnTiff } from './encode.ts'
import { readPng16 } from './png.ts'
import { checkDimensions, type Rgb16 } from './surface.ts'

// Browser decoding honours orientation and converts embedded colour to
// sRGB. White is part of the base photo only, never a watermark or mask.
async function decode({ file, width, height, mode }: Decode): Promise<Rgb16> {
  checkDimensions(width, height)
  if (mode === 'photo' && file.size > 512 * 1024 ** 2) throw Error('照片过大或不可读')
  if (mode !== 'photo' && file.type === 'image/tiff') return decodeOwnTiff(await file.arrayBuffer())
  const header = new DataView(await file.slice(0, 26).arrayBuffer())
  if (header.byteLength === 26 && header.getUint32(0) === 0x89504e47 && header.getUint8(24) === 16)
    return readPng16(file, width, height)
  const image = await sourceBitmap(file, width, height)
  try {
    const data = new Uint16Array(width * height * 3)
    const rows = stripHeight(width, height)
    const ctx = new OffscreenCanvas(width, rows).getContext('2d', { colorSpace: 'srgb', willReadFrequently: true })!
    ctx.fillStyle = 'white'
    for (let y = 0, dst = 0; y < height; y += rows) {
      const h = Math.min(rows, height - y)
      ctx.fillRect(0, 0, width, h)
      ctx.drawImage(image, 0, y, width, h, 0, 0, width, h)
      const pixels = ctx.getImageData(0, 0, width, h).data
      for (let i = 0; i < pixels.length; i += 4) {
        data[dst++] = pixels[i] * 257
        data[dst++] = pixels[i + 1] * 257
        data[dst++] = pixels[i + 2] * 257
      }
    }
    return { width, height, data }
  } finally { image.close() }
}

self.onmessage = async ({ data: request }: MessageEvent<Decode>) => {
  try {
    const image = await decode(request)
    const { width, height } = request
    if (image.width !== width || image.height !== height) throw Error('原片尺寸已变化')
    if (request.mode === 'photo') {
      const data = image.data.buffer
      self.postMessage({ width, height, data, transfer: 'srgb' }, { transfer: [data] })
      return
    }
    const { edge, mode } = request
    const fit = mode === 'inspect' && edge < Math.max(width, height) ? displayBitmap(image, edge) : undefined
    const bitmap = displayBitmap(image, mode === 'inspect' ? 0 : edge)
    self.postMessage({ bitmap, fit }, { transfer: fit ? [bitmap, fit] : [bitmap] })
  } catch (error) {
    self.postMessage({ error: error instanceof Error && /[\u4e00-\u9fff]/.test(error.message)
      ? error.message : '无法读取或处理高精度原片' })
  }
}
