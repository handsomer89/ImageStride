import type { Crop, Edit } from '../../core/model'
import { makePreview, previewByteLimit, previewEdgeLimit } from '../../core/presets/preview'
import { prepareLayers, renderLayers } from '../../engine/layers'
import { canvas, cropCanvas } from '../../engine/render'

export type PreviewFrames = { before: HTMLCanvasElement; after: HTMLCanvasElement }

// Mirror Viewer using only committed display buffers. cropCanvas returns the
// input itself for an uncropped frame, so copy it before painting any layers.
export async function photoFrames(frames: PreviewFrames, edit: Edit): Promise<PreviewFrames> {
  const before = cropCanvas(frames.before, edit)
  let after = frames.after === frames.before ? before : cropCanvas(frames.after, edit)
  if (edit.layers?.some((layer) => layer.visible && layer.opacity)) {
    await prepareLayers(edit.layers)
    if (after === frames.after || after === before) {
      const copy = canvas(after.width, after.height)
      copy.getContext('2d')!.drawImage(after, 0, 0)
      after = copy
    }
    renderLayers(after, edit.layers, edit.crop)
  }
  return { before, after }
}

export async function fileFrame(file: File) {
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > 32 * 1024 * 1024)
    throw Error('请选择 32 MiB 以内的 JPG、PNG 或 WebP 图片。')
  const bitmap = await createImageBitmap(file).catch(() => {
    throw Error('无法读取图片，请检查文件是否完整。')
  })
  try {
    const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height))
    const image = canvas(bitmap.width * scale, bitmap.height * scale)
    const ctx = image.getContext('2d')!
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(bitmap, 0, 0, image.width, image.height)
    return image
  } finally {
    bitmap.close()
  }
}

function thumbnail(frame: HTMLCanvasElement, crop: Crop, w: number, h: number) {
  const out = canvas(w, h)
  const ctx = out.getContext('2d')!
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, out.width, out.height)
  ctx.imageSmoothingQuality = 'high'
  const { width, height } = frame
  ctx.drawImage(
    frame,
    crop.x * width,
    crop.y * height,
    crop.w * width,
    crop.h * height,
    0,
    0,
    out.width,
    out.height,
  )
  return out
}

// Browsers may silently substitute PNG for an unsupported codec. If either
// side fails, retry both from the same uncompressed canvases in JPEG.
function encodePair(a: HTMLCanvasElement, b: HTMLCanvasElement, type: string, quality: number) {
  const prefix = 'data:' + type + ';base64,'
  try {
    const left = a.toDataURL(type, quality)
    if (!left.startsWith(prefix)) return
    if (left.length - prefix.length > Math.ceil(previewByteLimit / 3) * 4) return 'large'
    const right = a === b ? left : b.toDataURL(type, quality)
    if (!right.startsWith(prefix)) return
    const pair = makePreview(left, right)
    if (pair) return pair
    if ((left.length + right.length - 2 * prefix.length) * 0.75 > previewByteLimit) return 'large'
  } catch {
    return
  }
}

export function encodePreview({ before, after }: PreviewFrames, crop: Crop) {
  const w = Math.min(before.width, after.width)
  const h = Math.min(before.height, after.height)
  // Allow the rounding of two different resolutions of the same image.
  const mismatch = Math.abs(before.width * after.height - after.width * before.height)
  if (mismatch > Math.max(before.width, after.width, before.height, after.height))
    throw Error('处理前和处理后的图片宽高比不同，请选择构图一致的两张图片。')
  const longEdge = Math.max(w * crop.w, h * crop.h)
  const edge = Math.min(previewEdgeLimit, longEdge)
  const small = edge <= 320
  let webp = true
  for (const size of [edge, edge * 0.75, edge * 0.5]) {
    const scale = size / longEdge
    const width = w * crop.w * scale
    const height = h * crop.h * scale
    const a = thumbnail(before, crop, width, height)
    const b = before === after ? a : thumbnail(after, crop, width, height)
    if (webp) {
      for (const quality of small ? [0.9, 0.8] : [0.8, 0.65]) {
        const preview = encodePair(a, b, 'image/webp', quality)
        if (!preview) {
          webp = false
          break
        }
        if (preview !== 'large') return { preview, width: a.width, height: a.height }
      }
      if (webp) continue
    }
    for (const quality of small ? [0.92, 0.82] : [0.86, 0.68]) {
      const preview = encodePair(a, b, 'image/jpeg', quality)
      if (preview && preview !== 'large') return { preview, width: a.width, height: a.height }
    }
  }
  throw Error('生成预览图失败，请缩小选框或换一组图片。')
}
