import {
  bodyKeys,
  legacyLinked,
  pairs,
  portraitKeys,
  shapeKeys,
  type PortraitKey,
  type PortraitPatch,
  type Shape,
} from '../../engine/portrait/types.ts'

// Stable, user-facing groups for both save and sync. Keep each checkbox in a
// single place, including the right-hand controls and future skin sliders.
const titles = ['瑕疵', '皮肤调整', '面部重塑', '表情', '牙齿', '眼睛', '自然妆容', '全身美型'] as const
type Title = (typeof titles)[number]
const groups = new Map<PortraitKey, Title>()
function assign(title: Title, keys: readonly PortraitKey[]) {
  for (const key of keys) groups.set(key, title)
}
assign('全身美型', bodyKeys)
assign('瑕疵', ['acne', 'spots', 'textureKeep'])
assign('表情', ['smile', 'gumCover', 'gumCoverRight', 'mouthTilt'])
assign('牙齿', ['teeth', 'toothTone', 'toothDetail'])
assign('眼睛', [
  'eyesLight',
  'eyeBags',
  'darkCircles',
  'eyeLines',
  'sclera',
  'irisLight',
  'flashReflection',
  'browEyeDetail',
  'catchlight',
])
assign('自然妆容', ['rosy', 'browColor', 'lipColor', 'lipGloss'])

function section(key: PortraitKey): Title {
  return groups.get(key) ?? (shapeKeys.includes(key as keyof Shape) ? '面部重塑' : '皮肤调整')
}

export const portraitPresetGroups = titles.map((title) => ({
  title,
  keys: portraitKeys.filter((key) => section(key) === title),
}))

// The original four linked sliders used one stored value for both sides. A
// new left-only checklist selection needs to distinguish omission from linkage.
export function hasSingleLeft(patch?: PortraitPatch) {
  return !!patch && legacyLinked.some((k) => patch[k] !== undefined && patch[pairs[k]!] === undefined)
}

export const presetRegionLimit = 8

// Existing layers, including disabled layers with hand-painted masks, always
// keep their place when appending. Capacity is evaluated per target photo.
export function regionRoom(existing: number) {
  return Math.max(0, presetRegionLimit - existing)
}
