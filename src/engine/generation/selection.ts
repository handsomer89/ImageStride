import { matteFor, separate } from '../masks/prepare'
import { regionWeights } from '../masks/semantic'
import { sampleMap, unpack } from '../masks/raster'
import { installed, method } from '../../platform/models'
import { canvas, read } from '../render'
import { skyAlpha } from './sky'
import type { Selection } from './workflow'
import type { Size } from './geometry'
import { projectGarment, type GarmentSource } from './garment'

export type Mask = Size & { alpha: Uint8Array }
export function maskSize(image: Size) {
  const scale = Math.min(1, 1536 / Math.max(image.width, image.height))
  return {
    width: Math.max(1, Math.round(image.width * scale)),
    height: Math.max(1, Math.round(image.height * scale)),
  }
}

export function savedGarment(image: HTMLCanvasElement, edit: GarmentSource) {
  const size = maskSize(image)
  return projectGarment(edit, size, () => {
    const photo = canvas(size.width, size.height)
    const ctx = photo.getContext('2d', { willReadFrequently: true })!
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(image, 0, 0, size.width, size.height)
    return ctx.getImageData(0, 0, size.width, size.height)
  })
}

export async function initialMask(image: HTMLCanvasElement, region: Selection, gpu: boolean): Promise<Mask> {
  const { width, height } = maskSize(image)
  const alpha = new Uint8Array(width * height)
  if (region === 'sky') {
    const reduced = canvas(width, height)
    reduced.getContext('2d', { willReadFrequently: true })!.drawImage(image, 0, 0, width, height)
    // A sky can be selected in a landscape with no person or extra models.
    // Reuse a confident person map when one is available to protect hair.
    let person: Uint8Array | undefined
    if (installed('matte') || installed('segment')) {
      try {
        person = (await initialMask(image, 'person', gpu)).alpha
      } catch {
        /* no reliable subject */
      }
    }
    const sky = skyAlpha(read(reduced), person)
    if (!sky.some((v) => v > 128)) throw Error('未找到连续天空，请用画笔选择要调整的位置。')
    return { alpha: sky, width, height }
  }
  if (region === 'brush' || region === 'all')
    return { alpha: region === 'all' ? alpha.fill(255) : alpha, width, height }
  const cutout = region === 'person' || region === 'background'
  const useMatte = cutout && installed('matte') && method('cutout') !== 'semantic'
  if (!useMatte && !installed('segment'))
    throw Error(
      cutout ? '请先安装精细抠图或智能选区，也可手动画笔选取' : '请先安装智能选区模型，或用画笔手动选取',
    )
  const map = useMatte ? await matteFor(image, gpu, 'matte') : await separate(image, gpu)
  const bits = region === 'clothing' ? 16 : region === 'skin' ? 12 : region === 'hair' ? 2 : 62
  const at = sampleMap(useMatte ? unpack(map) : regionWeights(map, bits), map.w, map.h, width, height)
  for (let y = 0, i = 0; y < height; y++)
    for (let x = 0; x < width; x++, i++) {
      const v = region === 'background' ? 255 - at(x, y) : at(x, y)
      // Suppress soft false positives. The protected area remains byte-identical.
      alpha[i] = useMatte
        ? v < 4
          ? 0
          : v > 251
            ? 255
            : Math.round(v)
        : v < 20
          ? 0
          : v > 243
            ? 255
            : Math.round(((v - 20) * 255) / 224)
    }
  if (!alpha.some((x) => x > 100) || !alpha.some((x) => x < 90))
    throw Error('未分离出清晰的区域，请换用手动画笔。')
  return { alpha, width, height }
}
export function maskImage(mask: Mask, kind: 'overlay' | 'target' | 'reference') {
  const out = canvas(mask.width, mask.height)
  const ctx = out.getContext('2d')!,
    image = ctx.createImageData(out.width, out.height)
  for (let i = 0; i < mask.alpha.length; i++) {
    const j = i * 4,
      v = mask.alpha[i],
      a = kind === 'reference' ? v : 255
    image.data[j] = a
    image.data[j + 1] = kind === 'overlay' ? 65 : a
    image.data[j + 2] = kind === 'overlay' ? 70 : a
    image.data[j + 3] = kind === 'reference' ? 255 : kind === 'target' ? v : Math.round(v * 0.5)
  }
  ctx.putImageData(image, 0, 0)
  return out
}
