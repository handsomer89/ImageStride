import type { Edit } from '../../core/model.ts'
import { createField, tileSize } from '../garment/field.ts'
import { garmentRanges } from '../garment/settings.ts'
import { garmentWeights, fade } from '../garment/selection.ts'
import { valuesFor } from '../portrait/settings.ts'
import { bodyKeys, shapeKeys } from '../portrait/types.ts'
import { entire, limit, type Size } from './geometry.ts'
import type { Mask } from './selection.ts'

export type GarmentSource = Pick<Edit, 'garment' | 'portrait' | 'warps' | 'crop'>
export type GarmentSelection = { mask: Mask; hint: string; blocked: boolean }

function moved({ warps, portrait }: GarmentSource) {
  if (warps?.length) return true
  if (!portrait) return false
  return (
    portrait.landmarks.faces.some((_, face) => {
      const params = valuesFor(portrait, { face })
      return shapeKeys.some((k) => params[k] !== 0)
    }) ||
    portrait.landmarks.bodies.some((_, body) => {
      const params = valuesFor(portrait, { body })
      return bodyKeys.some((k) => params[k] !== 0)
    })
  )
}

// A source pixel explicitly erased by hand or protected by SAM must not
// disappear between two samples of a smaller generation mask. Cover the
// complete destination footprint and use the most restrictive source value.
function spans(offset: number, fraction: number, n: number, pixels: number) {
  const start = new Uint16Array(pixels),
    end = new Uint16Array(pixels)
  for (let i = 0; i < pixels; i++) {
    const a = (offset + (fraction * i) / pixels) * n,
      b = (offset + (fraction * (i + 1)) / pixels) * n
    start[i] = limit(Math.floor(a + 1e-8), 0, n - 1)
    end[i] = limit(Math.ceil(b - 1e-8), start[i] + 1, n)
  }
  return { start, end }
}

// Garment masks already follow rotation and mirroring in transformGarment.
// Their domain is the uncropped, *pre-shape* photograph. Never assume that
// body sculpting or a liquify brush preserved registered positions.
export function projectGarment(
  edit: GarmentSource,
  size: Size,
  pixels?: () => ImageData,
): GarmentSelection | undefined {
  const garment = edit.garment
  if (!garment) return
  const { width, height } = size
  if (![width, height].every((n) => Number.isSafeInteger(n) && n > 0 && n <= 1536))
    throw Error('生成选区大小无效')
  const alpha = new Uint8Array(width * height)
  const mask = { width, height, alpha }
  function stop(hint: string) {
    alpha.fill(0)
    return { mask, hint, blocked: true }
  }
  try {
    const crop = edit.crop ?? entire
    if (
      ![crop.x, crop.y, crop.w, crop.h].every(Number.isFinite) ||
      crop.w <= 0 ||
      crop.h <= 0 ||
      crop.x < -1e-7 ||
      crop.y < -1e-7 ||
      crop.x + crop.w > 1 + 1e-7 ||
      crop.y + crop.h > 1 + 1e-7
    )
      return stop('裁剪范围异常，未套用衣物选区。请手动涂抹需要修改的部分。')
    if (moved(edit)) return stop('照片已有形变，无法准确对齐衣物保护区。请手动涂抹需要修改的部分。')
    const weights = garmentWeights(garment, edit.portrait?.landmarks)
    const { w, h } = garment.map
    const cols = spans(crop.x, crop.w, w, width),
      rows = spans(crop.y, crop.h, h, height)
    for (let y = 0, k = 0; y < height; y++)
      for (let x = 0; x < width; x++, k++) {
        let value = 255
        for (let j = rows.start[y]; j < rows.end[y] && value; j++)
          for (let i = cols.start[x]; i < cols.end[x] && value; i++)
            value = Math.min(value, weights[j * w + i])
        alpha[k] = Math.round(255 * fade(value, 123, 238))
      }
    const { range } = garment
    const restricted = range && range !== 'all'
    if (restricted) {
      const image = pixels?.()
      if (!Object.hasOwn(garmentRanges, range) || !image || image.width !== width || image.height !== height)
        return stop('无法确认衣物明暗范围，请手动选择衣物。')
      const field = createField(image, (x, y) => alpha[y * width + x] / 255, range, 0, false)
      for (let y = 0; y < height; y += tileSize)
        for (let x = 0; x < width; x += tileSize) {
          const bottom = Math.min(y + tileSize, height),
            right = Math.min(x + tileSize, width)
          field.fill(x, y, right, bottom)
          for (let v = y; v < bottom; v++)
            for (let u = x; u < right; u++) alpha[v * width + u] = Math.round(255 * field.weight(u, v))
        }
    }
    if (!alpha.some((v) => v > 32)) return stop('当前画面没有可用的衣物选区，请手动涂抹。')
    const kind = garment.manual ? '手绘衣物选区' : garment.custom ? '衣物选区和保护范围' : '已有衣物选区'
    const tone = restricted ? '，按当前画面的' + garmentRanges[range] + '衣物筛选' : ''
    return { mask, hint: '已沿用' + kind + tone + '。请检查红色范围。', blocked: false }
  } catch {
    return stop('无法读取已保存的衣物选区。请手动涂抹需要修改的部分。')
  }
}
