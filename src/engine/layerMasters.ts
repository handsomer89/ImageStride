import type { Crop } from '../core/model'
import type { Layer } from './layers.ts'
import { generatedLayerImage, prepareLayers, renderLayers } from './layers.ts'
import { canComposite, type Size } from './generation/geometry.ts'
import { checkBackgroundSize, inspectBackground } from './masks/backgroundFile.ts'

export type LayerMaster = Size & { id: string }
type Store = (bytes: Uint8Array) => Promise<LayerMaster>
type Load = (id: string) => Promise<Uint8Array>

// Limit only the in-memory working copy. The original grid is kept separately
// in SQLite and is never included in every save, undo record or thumbnail.
export function needsMaster({ width, height }: Size) {
  return width * height > 2560000 || Math.max(width, height) > 2048
}

// Desktop image stamps and watermarks follow the same path as generated
// artwork. Decode into sRGB first so metadata and source paths stay private.
export async function importPhotoLayer(file: File, store: Store) {
  let info: ReturnType<typeof inspectBackground>
  let bytes: ArrayBuffer
  try {
    checkBackgroundSize(file.size)
    bytes = await file.arrayBuffer()
    info = inspectBackground(bytes)
  } catch (error) {
    throw Error(
      error instanceof Error ? error.message.replaceAll('背景照片', '图层图片') : '请选择有效的图层图片',
    )
  }
  const bitmap = await createImageBitmap(new Blob([bytes], { type: info.type }), {
    imageOrientation: 'from-image',
  })
  try {
    if (!canComposite(bitmap)) throw Error('图层图片超出原尺寸上限')
    const canvas = document.createElement('canvas')
    canvas.width = bitmap.width
    canvas.height = bitmap.height
    const context = canvas.getContext('2d', { colorSpace: 'srgb', willReadFrequently: true })
    if (!context) throw Error('无法创建图层画布')
    context.drawImage(bitmap, 0, 0)
    bitmap.close()
    return saveImageLayer(canvas, file.name.replace(/\.[^.]*$/, '') || '图片', store)
  } catch (error) {
    bitmap.close()
    throw error
  }
}

export async function saveImageLayer(image: HTMLCanvasElement, name: string, store: Store) {
  if (!needsMaster(image)) return generatedLayerImage(image, name)
  if (!canComposite(image)) throw Error('透明图层超过 6400 万像素或长边超过 16384 像素，请缩小选区。')
  const png = await new Promise<Blob>((resolve, reject) =>
    image.toBlob(
      (blob) => (blob ? resolve(blob) : reject(Error('无法编码原尺寸图层，请检查可用内存'))),
      'image/png',
    ),
  )
  const master = await store(new Uint8Array(await png.arrayBuffer()))
  if (master.width !== image.width || master.height !== image.height)
    throw Error('高清图层尺寸不匹配，未添加图层')
  const preview = document.createElement('canvas')
  const scale = Math.min(
    2048 / Math.max(image.width, image.height),
    Math.sqrt(2560000 / (image.width * image.height)),
  )
  preview.width = Math.max(1, Math.floor(scale * image.width))
  preview.height = Math.max(1, Math.floor(scale * image.height))
  const ctx = preview.getContext('2d', { willReadFrequently: true })!
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(image, 0, 0, preview.width, preview.height)
  const layer: Layer = await generatedLayerImage(preview, name)
  layer.master = master
  return layer
}

// Use the master for real exports and full-resolution inputs of subsequent
// edits. Decode just one large layer at a time and release it after drawing.
// A missing master is an explicit export error, never a silent quality drop.
export async function renderOutputLayers(
  canvas: HTMLCanvasElement,
  layers: Layer[],
  crop: Crop | null,
  load?: Load,
  signal?: AbortSignal,
) {
  if (!layers.some((l) => l.master && l.visible && l.opacity)) {
    await prepareLayers(layers)
    signal?.throwIfAborted()
    renderLayers(canvas, layers, crop)
    return
  }
  await visitLayers(layers, load, signal, (layer, bitmap) => {
    renderLayers(canvas, [layer], crop, bitmap)
  })
}

export async function visitLayers(
  layers: Layer[], load: Load | undefined, signal: AbortSignal | undefined,
  visit: (layer: Layer, bitmap?: ImageBitmap) => Promise<void> | void,
) {
  for (const layer of layers) {
    signal?.throwIfAborted()
    if (!layer.visible || !layer.opacity) continue
    const master = layer.master
    if (!master || layer.kind !== 'image') {
      await prepareLayers([layer])
      signal?.throwIfAborted()
      await visit(layer)
      continue
    }
    let bitmap: ImageBitmap | undefined
    try {
      if (!load || !canComposite(master)) throw Error('高清数据不可用')
      const bytes = await load(master.id)
      signal?.throwIfAborted()
      bitmap = await createImageBitmap(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'image/png' }))
      signal?.throwIfAborted()
      if (bitmap.width !== master.width || bitmap.height !== master.height) throw Error('数据尺寸不符')
      await visit(layer, bitmap)
    } catch {
      signal?.throwIfAborted()
      throw Error('无法读取高清图层「' + layer.name + '」，请恢复该图层或隐藏后重试。')
    } finally {
      bitmap?.close()
    }
  }
}
