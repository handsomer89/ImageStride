import { infer, installed } from '../../platform/models'
import type { ObjectPoint } from '../../platform/modelTypes'
import { pack, type Raster } from './raster'

export type { ObjectPoint }
export const objectReady = () => installed('sam-encoder') && installed('sam-decoder')

function selectionPixels(source: HTMLCanvasElement) {
  if (!source.width || !source.height) throw Error('请先读取照片')
  const scale = 1024 / Math.max(source.width, source.height)
  const w = Math.max(1, Math.round(source.width * scale))
  const h = Math.max(1, Math.round(source.height * scale))
  if (w === source.width && h === source.height) {
    const context = source.getContext('2d')
    if (context) return context.getImageData(0, 0, w, h)
  }
  const small = document.createElement('canvas')
  small.width = w
  small.height = h
  try {
    const ctx = small.getContext('2d', { willReadFrequently: true })
    if (!ctx) throw Error('暂时无法读取照片，请稍后重试')
    ctx.imageSmoothingEnabled = true
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(source, 0, 0, w, h)
    return ctx.getImageData(0, 0, w, h)
  } finally {
    small.width = small.height = 1
  }
}

/** Coordinates and the returned mask refer to the entire supplied canvas. */
export async function selectObject(
  source: HTMLCanvasElement,
  points: readonly ObjectPoint[],
  gpu: boolean,
  signal?: AbortSignal,
): Promise<Raster> {
  signal?.throwIfAborted()
  if (!objectReady()) throw Error('请在模型中心安装 SAM 2.1 点选物件的两个组件')
  if (points.length > 24) throw Error('每次选物最多使用 24 个点')
  const valid = (v: number) => Number.isFinite(v) && v >= 0 && v <= 1
  const hints = Array.from(points, (p) => {
    if (!p || !valid(p.x) || !valid(p.y) || typeof p.positive !== 'boolean') throw Error('选点位置无效')
    return { x: p.x, y: p.y, positive: p.positive }
  })
  if (!hints.some((p) => p.positive)) throw Error('请先点击要选中的物件')
  const image = selectionPixels(source)
  const { mask } = await infer('object', image, gpu, { points: hints, signal })
  signal?.throwIfAborted()
  if (!(mask instanceof Uint8Array) || mask.length !== image.width * image.height)
    throw Error('点选物件返回的选区尺寸无效')
  if (!mask.some((x) => x >= 128)) throw Error('未选中清晰物件，请在主体内部补一个点')
  return pack(image.width, image.height, 1, mask)
}
