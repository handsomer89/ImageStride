import { infer, installed, method } from '../../platform/models'
import { pack, type Raster } from '../masks/raster'
import { depthSize } from './size'

// Match preview and batch source orientation. Crop happens after local edits.
const cache = new WeakMap<HTMLCanvasElement, { gpu: boolean; route: string; map: Promise<Raster> }>()

async function calculateDepth(original: HTMLCanvasElement, gpu: boolean, id: 'depth' | 'depth-full') {
  if (!installed(id)) throw Error('请先在模型中心安装场景深度')
  const { width, height } = depthSize(original.width, original.height)
  const scaled = document.createElement('canvas')
  Object.assign(scaled, { width, height })
  const ctx = scaled.getContext('2d', { willReadFrequently: true })!
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(original, 0, 0, width, height)
  const result = await infer('depth', ctx.getImageData(0, 0, width, height), gpu, { variant: id })
  return pack(width, height, 1, result.depth)
}

export function depthFor(
  original: HTMLCanvasElement,
  gpu: boolean,
  refresh = false,
  id?: 'depth' | 'depth-full',
) {
  const cached = cache.get(original)
  const route = id ?? (method('depth') === 'depth' ? 'depth' : 'depth-full')
  if (!refresh && cached?.gpu === gpu && cached.route === route) return cached.map
  const map = calculateDepth(original, gpu, route)
  cache.set(original, { gpu, route, map })
  map.catch(() => {
    if (cache.get(original)?.map === map) cache.delete(original)
  })
  return map
}
