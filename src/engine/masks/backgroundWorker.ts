import { backgroundSize, checkBackgroundSize, inspectBackground } from './backgroundFile'
import { packImage } from './backgroundImage'

async function readBitmap(file: File) {
  checkBackgroundSize(file.size)
  const bytes = await file.arrayBuffer()
  const info = inspectBackground(bytes)
  self.postMessage({ phase: '正在解码背景照片' })
  // Decode precisely the bytes we inspected, with a signature-derived type.
  // Apply EXIF orientation once. Only fresh sRGB pixels reach the library.
  const bitmap = await createImageBitmap(new Blob([bytes], { type: info.type }), {
    imageOrientation: 'from-image',
  }).catch(() => {
    throw Error('无法解码背景照片，请检查文件是否完整')
  })
  const { width, height } = bitmap
  if (
    !((width === info.width && height === info.height) || (width === info.height && height === info.width))
  ) {
    bitmap.close()
    throw Error('背景照片实际尺寸与文件头不一致')
  }
  return bitmap
}

async function decode(file: File, preserve: boolean) {
  const bitmap = await readBitmap(file)
  try {
    const { width, height } = bitmap
    const { w, h } = backgroundSize(width, height)
    const surface = new OffscreenCanvas(w, h)
    const context = surface.getContext('2d', { colorSpace: 'srgb', willReadFrequently: true })
    if (!context) throw Error('无法创建背景画布')
    context.imageSmoothingQuality = 'high'
    context.drawImage(bitmap, 0, 0, w, h)
    const image = packImage(context.getImageData(0, 0, w, h))
    if (!preserve || (w === width && h === height)) return { image }

    self.postMessage({ phase: '正在编码原尺寸背景照片' })
    surface.width = width
    surface.height = height
    context.drawImage(bitmap, 0, 0)
    // Release the decoder before allocating the PNG encoder's buffers.
    bitmap.close()
    const png = await surface.convertToBlob({ type: 'image/png' }).catch(() => {
      throw Error('原尺寸背景照片编码失败，请检查可用内存')
    })
    return { image, png, width, height }
  } finally {
    bitmap.close()
  }
}

self.onmessage = async ({ data }: MessageEvent<{ file: File; preserve: boolean }>) => {
  try {
    self.postMessage(await decode(data.file, data.preserve))
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : '无法处理背景照片' })
  }
}
