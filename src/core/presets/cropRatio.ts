import { full, reshape } from '../cropGeometry.ts'
import { isManual, sizeOf, syncGroup, type Crop, type Edit, type Photo } from '../model.ts'

// Match the maximum output edge. Fractions encode portrait orientation,
// so no subject position, pixel dimensions or camera orientation are needed.
export function validCropRatio(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 1 / 65535 && value <= 65535
}

// Recover familiar ratios even if a normalized drag introduces a last-bit
// error. Do not round e.g. 819.2 to 819 before extracting a 4:5 preset.
function fraction(ratio: number) {
  for (let h = 1; h <= 100; h++) {
    const w = Math.round(ratio * h)
    if (w > 0 && w <= 100 && Math.abs(w / h - ratio) < 1e-12) return [w, h] as const
  }
}

export function captureRatio(aspect: number, crop: Crop | null) {
  const ratio = crop ? (aspect * crop.w) / crop.h : aspect
  if (!validCropRatio(ratio)) return
  const pair = fraction(ratio)
  return pair ? pair[0] / pair[1] : ratio
}

export function ratioLabel(ratio: number) {
  const pair = fraction(ratio)
  const value = pair ? pair.join('∶') : Number(ratio.toPrecision(6)) + '∶1'
  return value + ' · ' + (ratio === 1 ? '方图' : ratio > 1 ? '横图' : '竖图')
}

// Reuse the crop tool's geometry. A target keeps its own center and area
// where possible. No image decode, translation of brush strokes or rotation.
export function applyCropRatio(
  photo: Photo,
  edit: Edit,
  ratio: number | undefined,
  protect: boolean,
  issues?: Set<string>,
): Edit {
  if (ratio === undefined) return edit
  const { width, height } = sizeOf({ ...photo, edit }, false)
  if (!validCropRatio(ratio) || ratio > width || ratio < 1 / height) {
    issues?.add('裁剪比例超出画幅，已保留当前构图')
    return edit
  }
  const frame = edit.crop ?? full
  const pair = fraction(ratio)
  const normalized = pair ? (pair[0] * height) / (pair[1] * width) : (ratio * height) / width
  const crop = reshape(frame, normalized, { w: width, h: height })
  if (crop === frame) return edit
  if (protect && isManual(edit, 'crop')) {
    issues?.add('已保留手动裁剪')
    return edit
  }
  const result = { ...edit }
  syncGroup(result, 'crop', crop)
  return result
}
