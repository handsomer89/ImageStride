import { infer, installed } from '../../platform/models'
import { segment } from '../portrait/detect'
import { pack, unpack, type Raster } from './raster'
import { subjectMatte } from './subject'
import { cutoutLabels, subjectFromSquare, type MatteQuality } from './cutout'

const parts = new WeakMap<HTMLCanvasElement, { gpu: boolean; map: Promise<Raster> }>()
type Fine = Exclude<MatteQuality, 'semantic'>
const alphas = new WeakMap<HTMLCanvasElement, { gpu: boolean; quality: Fine; map: Promise<Raster> }>()
const subjects = new WeakMap<HTMLCanvasElement, { map: Raster; fine?: Raster; result: Raster }>()

function hasBothRegions(matte: Raster) {
  const alpha = unpack(matte)
  return alpha.some((x) => x >= 120) && alpha.some((x) => x <= 95)
}

function aligned(src: HTMLCanvasElement, map: Raster, fine?: Raster) {
  const prior = subjects.get(src)
  if (prior?.map === map && prior.fine === fine) return prior.result
  const scale = Math.min(1, (fine ? 1536 : 1024) / Math.max(src.width, src.height))
  const c = document.createElement('canvas')
  c.width = Math.max(1, Math.round(src.width * scale))
  c.height = Math.max(1, Math.round(src.height * scale))
  const ctx = c.getContext('2d', { willReadFrequently: true })!
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(src, 0, 0, c.width, c.height)
  const result = subjectMatte(ctx.getImageData(0, 0, c.width, c.height), map, fine)
  subjects.set(src, { map, fine, result })
  return result
}

export async function separate(src: HTMLCanvasElement, gpu: boolean) {
  const previous = parts.get(src)
  if (previous?.gpu === gpu) return previous.map
  const map = segment(src, gpu).then(({ result }) => pack(result.width, result.height, 2, result.data))
  parts.set(src, { gpu, map })
  map.catch(() => parts.delete(src))
  return map
}
async function refine(src: HTMLCanvasElement, gpu: boolean, quality: Fine) {
  if (!installed(quality)) throw Error('请在模型中心安装' + cutoutLabels[quality])
  if (quality !== 'matte') {
    // Bound the IPC copy for full-resolution exports. The utility process
    // does the final half-pixel resize to the graph's fixed square input.
    const scale = Math.min(1, 2048 / Math.max(src.width, src.height))
    let input = src
    if (scale < 1) {
      input = document.createElement('canvas')
      input.width = Math.max(1, Math.round(src.width * scale))
      input.height = Math.max(1, Math.round(src.height * scale))
      const ctx = input.getContext('2d', { willReadFrequently: true })!
      ctx.imageSmoothingQuality = 'high'
      ctx.drawImage(src, 0, 0, input.width, input.height)
    }
    const pixels = input.getContext('2d')!.getImageData(0, 0, input.width, input.height)
    const { mask } = await infer('matte', pixels, gpu, { variant: quality })
    return subjectFromSquare(mask, src)
  }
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
    matte = aligned(src, map)
  } else {
    const prev = alphas.get(src)
    if (prev?.gpu === gpu && prev.quality === quality) matte = await prev.map
    else {
      const map = refine(src, gpu, quality)
      alphas.set(src, { gpu, quality, map })
      map.catch(() => {
        if (alphas.get(src)?.map === map) alphas.delete(src)
      })
      matte = await map
    }
    // A coarse person map often sees dark suits and pale dresses missed
    // by a fine hair matte. It is an optional local aid, never a download.
    // BiRefNet already includes held objects. A person-only semantic mask
    // would erase these regions, so fusion belongs to MODNet alone.
    if (quality === 'matte') {
      const map =
        existing ?? (installed('segment') ? await separate(src, gpu).catch(() => undefined) : undefined)
      if (map) matte = aligned(src, map, hasBothRegions(matte) ? matte : undefined)
    }
  }
  if (!hasBothRegions(matte)) throw Error('未分离出清晰的人物与背景，原有设置未变')
  return matte
}
