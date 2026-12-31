import { displayCanvas } from '../../engine/precision/display.ts'
import { makeProxy } from '../../engine/precision/proxy.ts'

// Borrow the finished, opaque sRGB canvas. Expand byte codes exactly once
// for the same linear-light area filter as RGB16. No decode or edit replay.
self.onmessage = ({ data: { bitmap, edge } }: MessageEvent<{ bitmap: ImageBitmap; edge: number }>) => {
  const { width, height } = bitmap
  const strip = new OffscreenCanvas(width, Math.min(128, height))
  const ctx = strip.getContext('2d', { willReadFrequently: true })!
  ctx.globalCompositeOperation = 'copy'
  const data = new Uint16Array(width * height * 3)
  for (let y = 0, i = 0; y < height; y += strip.height) {
    const rows = Math.min(strip.height, height - y)
    ctx.drawImage(bitmap, 0, y, width, rows, 0, 0, width, rows)
    const rgba = ctx.getImageData(0, 0, width, rows).data
    for (let j = 0; j < rgba.length; j += 4) {
      if (rgba[j + 3] !== 255) throw Error('Unexpected alpha')
      data[i++] = rgba[j] * 257
      data[i++] = rgba[j + 1] * 257
      data[i++] = rgba[j + 2] * 257
    }
  }
  bitmap.close()
  const result = displayCanvas(makeProxy({ width, height, data, scale: 1, transfer: 'srgb' }, edge))
    .transferToImageBitmap()
  self.postMessage(result, { transfer: [result] })
}
