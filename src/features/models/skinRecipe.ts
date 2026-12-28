import { tr } from '../../i18n/index.ts'
import { adjust, blank, type Edit } from '../../core/model.ts'
import type { Face } from '../../engine/faces'
import { faceArea } from '../../engine/matching/alignment.ts'
import { complexionDefaults, type ComplexionSettings } from '../../engine/portrait/complexion.ts'
import type { RepairSettings } from '../../engine/portrait/repair'
import { changePortrait } from '../../engine/portrait/settings.ts'
import type { Landmarks } from '../../engine/portrait/types'

export type SkinFeature = 'repair' | 'tone' | 'texture'
export type FaceOption = { index: number; face: Face }
type Subject = FaceOption & { points: Landmarks; options: FaceOption[] }
type Trial = { edit: Edit; summary: string; repair?: RepairSettings; tone?: ComplexionSettings }

// Rank in image pixels. Keep the other meshes in place for the editor's
// overlapping-face protection, but request only the main subject's patch.
export function skinSubject(
  points: Landmarks,
  { width, height }: Pick<ImageData, 'width' | 'height'>,
  feature: SkinFeature,
  selected?: number,
): Subject {
  if (!points.faces.length) throw Error('未定位到人脸，请换用清晰的人像照片')
  const options: FaceOption[] = []
  let best: FaceOption | undefined
  let area = 0
  for (const [index, row] of points.faces.entries()) {
    const face = faceArea(row, width / height)
    if (!face || face.x < 0 || face.x > 1 || face.y < 0 || face.y > 1 || row.length < 468) continue
    const span = Math.hypot((row[454].x - row[234].x) * width, (row[454].y - row[234].y) * height)
    if (span < 18) continue
    const mesh = row.slice(0, 468)
    const x = mesh.map((p) => p.x * width)
    const y = mesh.map((p) => p.y * height)
    const w = Math.max(...x) - Math.min(...x)
    const h = Math.max(...y) - Math.min(...y)
    // Match the 96 px padded crop required by prepareRepair / prepareComplexion.
    if (!Number.isFinite(w + h) || (feature !== 'texture' && 1.5 * Math.max(w, h) < 96)) continue
    const score = span * face.size * width
    const option = { index, face }
    options.push(option)
    if (score > area) {
      area = score
      best = option
    }
  }
  if (!best) throw Error('人脸太小或不完整，请换用脸部更清晰的近景照片')
  const subject = selected === undefined ? best : options.find((option) => option.index === selected)
  if (!subject) throw Error('这张脸已无法定位，请重新选择')
  return { ...subject, points, options }
}

// Start with an empty edit for each side. Never mix in adjustments from
// the current project, the comparison on the other side or an auto preset.
export function skinTrial(feature: SkinFeature, id: string, { points, face, index }: Subject): Trial {
  const edit = blank()
  const person = { face: index }
  if (feature === 'repair') {
    edit.portrait = changePortrait(undefined, points, { acne: 75, spots: 75 }, person)
    if (id === 'classic') return { edit, summary: '祛痘 75 · 祛斑 75' }
    if (id === 'neural' || id === 'hybrid')
      return { edit, repair: { mode: id, protect: true }, summary: '祛痘祛斑 75 · 保留深色痣' }
  }
  if (feature === 'tone') {
    const { strength, texture } = complexionDefaults
    if (id === 'classic')
      return { edit: adjust({ ...edit, face }, { even: strength }), summary: tr('局部均匀肤色 {0}', strength) }
    if (id === 'neural')
      return { edit, tone: { strength, texture }, summary: tr('AI 匀肤 {0} · 肌理保留 {1}', strength, texture) }
  }
  if (feature === 'texture') {
    if (id === 'smooth') return { edit: adjust({ ...edit, face }, { smooth: 60 }), summary: '质感磨皮 60' }
    if (id === 'frequency' || id === 'neutral') {
      const patch = id === 'frequency' ? { frequency: 60 } : { neutralGray: 60 }
      edit.portrait = changePortrait(undefined, points, patch, person)
      return { edit, summary: id === 'frequency' ? '高低频磨皮 60' : '中性灰平整 60' }
    }
  }
  throw Error('未找到所选美肤算法')
}
