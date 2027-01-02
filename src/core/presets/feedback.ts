import { supportedBody, supportedFace } from '../../engine/portrait/shape.ts'
import {
  bodyKeys,
  keyNames,
  pairs,
  shapeGroups,
  shapeKeys,
  type Body,
  type Landmarks,
  type PortraitKey,
  type PortraitPatch,
  type Shape,
} from '../../engine/portrait/types.ts'

// Keep the same sides as the paired sliders. The anatomy of a person in the
// photo can differ from the named side of a control, especially after a flip.
const regions = {
  slimBody: '全身',
  neckLength: '颈部',
  neckWidth: '左颈',
  neckWidthRight: '右颈',
  shoulderLift: '左肩',
  shoulderLiftRight: '右肩',
  shoulders: '左肩',
  shouldersRight: '右肩',
  arms: '左臂',
  armsRight: '右臂',
  upperArm: '左上臂',
  upperArmRight: '右上臂',
  forearm: '左前臂',
  forearmRight: '右前臂',
  waist: '腰部',
  waistLength: '腰部',
  torsoLength: '上身',
  legs: '腿部',
  thigh: '大腿',
  calf: '小腿',
  legLength: '腿部',
  thighLength: '大腿',
  calfLength: '小腿',
} satisfies Record<keyof Body, string>

const faceRegions = new Map<PortraitKey, string>()
for (const { title, keys } of shapeGroups) {
  for (const k of keys) {
    const peer = pairs[k]
    const region = title === '眼睛' ? '眼' : title === '眉毛' ? '眉' : title === '脸型' ? '脸' : title
    faceRegions.set(k, peer ? '左' + region : title)
    if (peer) faceRegions.set(peer, '右' + region)
  }
}

// Only report a full skip if no detected subject passes the renderer's own
// geometry checks. One usable subject is enough to keep the shared parameter.
export function availablePortrait(
  request: PortraitPatch,
  requested: readonly PortraitKey[],
  points: Landmarks,
  width: number,
  height: number,
  previous?: PortraitPatch,
) {
  const patch: PortraitPatch = {}
  const issues = new Set<string>()
  const missing = new Set<string>()
  const partial = new Set<string>()
  for (const k of requested) {
    const body = bodyKeys.includes(k as keyof Body)
    const shape = shapeKeys.includes(k as keyof Shape)
    const subjects = body ? points.bodies : points.faces
    let usable = 0
    for (const row of subjects) {
      const supported = body
        ? supportedBody(row, width, height, k as keyof Body)
        : !shape || supportedFace(row, width, height, k as keyof Shape)
      if (supported) usable++
    }
    if (usable || (!request[k] && previous?.[k])) patch[k] = request[k]
    if (!request[k] || k === 'textureKeep' || (usable && usable === subjects.length)) continue
    if (!subjects.length) {
      issues.add(body ? '未定位到身形，已跳过身形调整' : '未定位到人脸，已跳过面部调整')
      continue
    }
    const region = body ? regions[k as keyof Body] : (faceRegions.get(k) ?? keyNames[k])
    if (!usable) missing.add(region)
    else partial.add(region)
  }
  for (const region of missing) issues.add(region + '定位不足，已跳过')
  for (const region of partial) {
    if (!missing.has(region)) issues.add('部分人物' + region + '定位不足，仅调整可用部位')
  }
  return { patch, issues }
}

// This replaces the existing one-shot notification, never one popup per
// photo or detector. A fallback and a fully skipped step are both notices.
export function recipeNotices(byPhoto: readonly ReadonlySet<string>[]) {
  const counts = new Map<string, number>()
  let affected = 0
  for (const issues of byPhoto) {
    if (issues.size) affected++
    for (const issue of issues) counts.set(issue, (counts.get(issue) ?? 0) + 1)
  }
  const top = [...counts].sort(([, a], [, b]) => b - a).slice(0, 3)
  return { affected, top, total: counts.size }
}

export function recipeSummary(updated: number, byPhoto: readonly ReadonlySet<string>[]) {
  const { affected, top, total } = recipeNotices(byPhoto)
  const result = updated ? '已应用到 ' + updated + ' 张照片，可逐张撤销' : '没有需要更新的参数'
  if (!affected) return result
  const single = byPhoto.length === 1
  const details = top
    .map(([issue, n]) => issue + (single || n === affected ? '' : '（' + n + ' 张）'))
    .join(' · ')
  const extra = total > top.length ? ' 等 ' + total + ' 项提示' : ''
  if (single) return details + extra + ' · ' + (updated ? '其余可用调整已应用' : result)
  return result + ' · ' + affected + ' 张有提示 · ' + details + extra
}
