import { infer, installed } from '../../platform/models'
import { segment } from '../portrait/detect'
import { pack, unpack, type Raster } from './raster'
import { regionWeights } from './semantic'
import type { MatteQuality } from './background'

const parts = new WeakMap<HTMLCanvasElement, { gpu: boolean; map: Promise<Raster> }>()
const alphas = new WeakMap<HTMLCanvasElement, { gpu: boolean; map: Promise<Raster> }>()

export async function separate(src: HTMLCanvasElement, gpu: boolean) {
  const previous = parts.get(src)
  if (previous?.gpu === gpu) return previous.map
  const map = segment(src, gpu).then(({ result }) => pack(result.width, result.height, 2, result.data))
  parts.set(src, { gpu, map })
  map.catch(() => parts.delete(src))
  return map
}
async function refine(src: HTMLCanvasElement, gpu: boolean) {
  if (!installed('matte')) throw Error('请在模型中心安装精细抠图')
  const scale = Math.min(1, 1024 / Math.max(src.width, src.height), 640 / Math.min(src.width, src.height))
  const snap = (len: number) => Math.max(32, Math.round((len * scale) / 32) * 32)
  const c = document.createElement('canvas')
  c.width = snap(src.width)
  c.height = snap(src.height)
  const ctx = c.getContext('2d', { willReadFrequently: true })!
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(src, 0, 0, c.width, c.height)
  const { mask } = await infer('matte', ctx.getImageData(0, 0, c.width, c.height), gpu)
  return pack(c.width, c.height, 1, new Uint8Array(mask))
}
export async function matteFor(
  src: HTMLCanvasElement,
  gpu: boolean,
  quality: MatteQuality,
  existing?: Raster,
) {
  let matte: Raster
  if (quality === 'semantic') {
    const map = existing ?? (await separate(src, gpu))
    matte = pack(map.w, map.h, 1, regionWeights(map, 62))
  } else {
    const prev = alphas.get(src)
    if (prev?.gpu === gpu) matte = await prev.map
    else {
      const map = refine(src, gpu)
      alphas.set(src, { gpu, map })
      map.catch(() => alphas.delete(src))
      matte = await map
    }
  }
  const alpha = unpack(matte)
  if (!alpha.some((x) => x >= 120) || !alpha.some((x) => x <= 95))
    throw Error('未分离出清晰的人物与背景，原有设置未变')
  return matte
}
