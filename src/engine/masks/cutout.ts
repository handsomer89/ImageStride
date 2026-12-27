import { pack, sampleMap } from './raster.ts'
import type { ModelId } from '../../platform/modelTypes.ts'

export const cutoutLabels = {
  biref: '通用抠图',
  matte: '精细抠图',
  'biref-lite': '轻量抠图',
  semantic: '智能选区',
} as const
export type MatteQuality = keyof typeof cutoutLabels
export const isMatteQuality = (value: unknown): value is MatteQuality =>
  typeof value === 'string' && Object.hasOwn(cutoutLabels, value)
export const cutoutModel = (quality: MatteQuality) => (quality === 'semantic' ? 'segment' : quality)

// Preserve the meaning of existing MODNet/semantic recipes. New optional
// cutouts can also be opened on machines with only the original models.
export function replayCutout(quality: MatteQuality, ready: (id: ModelId) => boolean): MatteQuality {
  if (quality === 'semantic' || quality === 'matte' || ready(quality)) return quality
  if (ready('biref')) return 'biref'
  if (ready('matte')) return 'matte'
  if (ready('biref-lite')) return 'biref-lite'
  return ready('segment') ? 'semantic' : quality
}

export function subjectSize(image: { width: number; height: number }) {
  const scale = Math.min(1, 1536 / Math.max(image.width, image.height))
  return {
    width: Math.max(1, Math.round(image.width * scale)),
    height: Math.max(1, Math.round(image.height * scale)),
  }
}

// Restore the photo's aspect before applying any brush or edge controls.
// The generation mask samples this same raster at 1:1, including the
// foreground/background thresholds used when placing a generated scene.
export function subjectFromSquare(mask: Uint8ClampedArray, image: { width: number; height: number }) {
  const { width, height } = subjectSize(image)
  if (mask.length !== 1024 * 1024) throw Error('BiRefNet 蒙版尺寸无效')
  const at = sampleMap(new Uint8Array(mask.buffer, mask.byteOffset, mask.length), 1024, 1024, width, height)
  const alpha = new Uint8Array(width * height)
  for (let y = 0, i = 0; y < height; y++) {
    for (let x = 0; x < width; x++, i++) {
      const a = at(x, y)
      alpha[i] = a > 251 ? 255 : a < 4 ? 0 : 255 - Math.round(255 - a)
    }
  }
  return pack(width, height, 1, alpha)
}
