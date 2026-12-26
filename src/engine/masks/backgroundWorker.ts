import { backgroundSize, checkBackgroundSize, inspectBackground } from './backgroundFile'
import { packImage } from './backgroundImage'

async function decode(file: File) {
  checkBackgroundSize(file.size)
  const bytes = await file.arrayBuffer()
  const info = inspectBackground(bytes)
  self.postMessage({ phase: '正在解码背景照片' })
  // Decode precisely the bytes we inspected, with a signature-derived type.
  // The browser applies EXIF orientation. No file name, source bytes, EXIF or
  // colour profile is passed back to the editor.
  const bitmap = await createImageBitmap(new Blob([bytes], { type: info.type }), {
    imageOrientation: 'from-image',
  }).catch(() => {
    throw Error('无法解码背景照片，请检查文件是否完整')
  })
  try {
    const { width, height } = bitmap
    if (
      !((width === info.width && height === info.height) || (width === info.height && height === info.width))
    )
      throw Error('背景照片实际尺寸与文件头不一致')
    const { w, h } = backgroundSize(width, height)
    const surface = new OffscreenCanvas(w, h)
    const context = surface.getContext('2d', { colorSpace: 'srgb', willReadFrequently: true })
    if (!context) throw Error('无法创建背景画布')
    context.imageSmoothingQuality = 'high'
    context.drawImage(bitmap, 0, 0, w, h)
    return context.getImageData(0, 0, w, h)
  } finally {
    bitmap.close()
  }
}

self.onmessage = async ({ data }: MessageEvent<File>) => {
  try {
    const pixels = await decode(data)
    self.postMessage({ phase: '正在保存背景像素' })
    self.postMessage({ image: packImage(pixels) })
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : '无法处理背景照片' })
  }
}
