export type Point = { x: number; y: number; visibility?: number }
export const finishNames = {
  oilControl: '祛油光',
  eyeBags: '减淡眼袋',
  foreheadLines: '抬头纹',
  browLines: '眉间纹',
  eyeLines: '眼周纹',
  smileLines: '法令纹',
  lipLines: '唇纹修整',
  sclera: '眼白净化',
  irisLight: '虹膜提亮',
  flashReflection: '闪光反色',
  browEyeDetail: '眉眼清晰',
  catchlight: '眼神光增强',
  toothTone: '牙齿祛黄',
  toothDetail: '牙齿清晰度',
  browColor: '眉色加深',
  lipColor: '自然唇色',
  lipGloss: '唇部光泽',
} as const
export type FinishKey = keyof typeof finishNames | 'smileLinesRight'
export const finishKeys = [...Object.keys(finishNames), 'smileLinesRight'] as FinishKey[]
const colourNames = {
  skinBalance: '肤色均匀',
  skinRedness: '减淡泛红',
  skinYellow: '减淡黄气',
  skinLift: '提亮暗部',
} as const
export type SkinColourKey = keyof typeof colourNames
export const skinColourKeys = Object.keys(colourNames) as SkinColourKey[]
const neckNames = { neckLines: '淡化颈纹', jawContour: '下颌轮廓', doubleChin: '淡化双下巴' } as const
export const neckKeys = Object.keys(neckNames) as (keyof typeof neckNames)[]
export type Skin = Partial<Record<FinishKey | SkinColourKey | keyof typeof neckNames, number>> & {
  acne: number
  spots: number
  darkCircles: number
  teeth: number
  eyesLight: number
  rosy: number
  textureKeep?: number
  neutralGray?: number
  frequency?: number
  lowFrequency?: number
  highFrequency?: number
}
const skinNames: Record<Exclude<keyof Skin, 'smileLinesRight'>, string> = {
  acne: '祛痘',
  spots: '祛斑',
  darkCircles: '淡化黑眼圈',
  teeth: '牙齿美白',
  eyesLight: '眼睛提亮',
  rosy: '肤色红润',
  textureKeep: '质感保留',
  neutralGray: '中性灰平整',
  frequency: '高低频磨皮',
  lowFrequency: '低频平整',
  highFrequency: '高频增强',
  ...colourNames,
  ...neckNames,
  ...finishNames,
}
const shapeNames = {
  脸型: {
    slimFace: '瘦脸',
    temple: '太阳穴',
    cheekbone: '颧骨收窄',
    jaw: '收下颌',
    smallFace: '小脸',
    vFace: 'V 脸',
    faceWidth: '脸宽',
    foreheadWidth: '额头宽度',
    forehead: '额头高度',
    philtrum: '人中长度',
    midFace: '中庭长度',
    lowerFace: '下庭长度',
    chin: '下巴长度',
    chinPoint: '尖下巴',
    jawLength: '下颌长度',
  },
  眉毛: {
    browThickness: '眉毛粗细',
    browDistance: '收眉距',
    browTilt: '眉尾下倾',
    browArch: '眉峰弧度',
    browHeight: '眉毛位置',
  },
  眼睛: {
    eyeSize: '眼睛大小',
    irisSize: '眼瞳大小',
    eyeHeight: '眼高',
    eyeWidth: '眼宽',
    eyeDistance: '眼间距',
    innerCorner: '内眼角',
    outerCorner: '外眼角',
    lowerLid: '眼睑下至',
    eyeTilt: '眼尾上扬',
    eyePosition: '眼睛位置',
  },
  鼻子: {
    noseSize: '鼻子大小',
    nosePosition: '鼻子上移',
    noseShift: '鼻子左右',
    noseBridge: '鼻梁宽度',
    noseWidth: '瘦鼻翼',
    noseLength: '鼻子长度',
    noseTip: '鼻尖大小',
  },
  嘴巴: {
    mouthSize: '嘴巴大小',
    mouthWidth: '嘴宽',
    mouthPosition: '嘴巴下移',
    mouthShift: '嘴巴左右',
    gumCover: '露龈调整',
    cupidBow: 'M 唇',
    mouthTilt: '嘴巴倾斜',
    upperLip: '丰上唇',
    lowerLip: '丰下唇',
    smile: '微笑',
  },
}
const bodyNames = {
  整体: { slimBody: '一键瘦身' },
  肩颈: { neckLength: '脖子长度', neckWidth: '瘦脖子', shoulderLift: '直角肩', shoulders: '肩宽收窄' },
  上身: {
    arms: '瘦手臂',
    upperArm: '瘦上臂',
    forearm: '瘦前臂',
    waist: '瘦腰',
    waistLength: '腰部长度',
    torsoLength: '上身长度',
  },
  腿部: {
    legs: '瘦腿',
    thigh: '瘦大腿',
    calf: '瘦小腿',
    legLength: '长腿',
    thighLength: '大腿长度',
    calfLength: '小腿长度',
  },
}
type Members<T> = { [K in keyof T]: keyof T[K] }[keyof T]
type FaceKey = Members<typeof shapeNames>
type BodyKey = Members<typeof bodyNames>
const facePairs = [
  'slimFace',
  'temple',
  'cheekbone',
  'jaw',
  'faceWidth',
  'foreheadWidth',
  'forehead',
  'chinPoint',
  'browThickness',
  'browDistance',
  'browTilt',
  'browArch',
  'browHeight',
  'eyeSize',
  'irisSize',
  'eyeHeight',
  'eyeWidth',
  'eyeDistance',
  'innerCorner',
  'outerCorner',
  'lowerLid',
  'eyeTilt',
  'eyePosition',
  'gumCover',
] as const satisfies readonly FaceKey[]
const bodyPairs = [
  'neckWidth',
  'shoulderLift',
  'shoulders',
  'arms',
  'upperArm',
  'forearm',
] as const satisfies readonly BodyKey[]

// Old project files only know the original keys. New fields are optional until the
// project layer resolves all defaults. Explicit zero always differs from omission.
type LegacyFace =
  | 'slimFace'
  | 'jaw'
  | 'chin'
  | 'forehead'
  | 'eyeSize'
  | 'eyeDistance'
  | 'eyeTilt'
  | 'noseWidth'
  | 'noseLength'
  | 'mouthSize'
  | 'smile'
type LegacyBody = 'slimBody' | 'waist' | 'shoulders' | 'arms' | 'legs' | 'legLength'
export type Shape = Record<LegacyFace, number> &
  Partial<Record<FaceKey | `${(typeof facePairs)[number]}Right`, number>>
export type Body = Record<LegacyBody, number> &
  Partial<Record<BodyKey | `${(typeof bodyPairs)[number]}Right`, number>>
export type PortraitValues = Required<Skin & Shape & Body>
export type PortraitKey = keyof PortraitValues
export type PortraitPatch = Partial<PortraitValues>
export const legacyLinked = ['forehead', 'eyeDistance', 'shoulders', 'arms'] as const

function groups<T extends Record<string, Record<string, string>>>(source: T) {
  return Object.entries(source).map(([title, group]) => ({ title, keys: Object.keys(group) as Members<T>[] }))
}
export const shapeGroups = groups(shapeNames)
export const bodyGroups = groups(bodyNames)
export const skinKeys = [...Object.keys(skinNames), 'smileLinesRight'] as PortraitKey[]
export const shapeKeys = shapeGroups.flatMap((g) => g.keys) as (keyof Shape)[]
export const bodyKeys = bodyGroups.flatMap((g) => g.keys) as (keyof Body)[]
const labels = {
  ...skinNames,
  ...shapeNames.脸型,
  ...shapeNames.眉毛,
  ...shapeNames.眼睛,
  ...shapeNames.鼻子,
  ...shapeNames.嘴巴,
  ...bodyNames.整体,
  ...bodyNames.肩颈,
  ...bodyNames.上身,
  ...bodyNames.腿部,
}
export const keyNames = { ...labels } as Record<PortraitKey, string>
export const pairs: Partial<Record<PortraitKey, PortraitKey>> = { smileLines: 'smileLinesRight' }
keyNames.smileLinesRight = finishNames.smileLines + ' · 右'
for (const k of facePairs) {
  const other = `${k}Right` as const
  pairs[k] = other
  keyNames[other] = labels[k] + ' · 右'
  shapeKeys.push(other)
}
for (const k of bodyPairs) {
  const other = `${k}Right` as const
  pairs[k] = other
  keyNames[other] = labels[k] + ' · 右'
  bodyKeys.push(other)
}
// Keep left/right checkboxes adjacent in the preset and batch dialogs.
export const portraitKeys = (Object.keys(labels) as PortraitKey[]).flatMap((k) =>
  pairs[k] ? [k, pairs[k]!] : [k],
)
export const portraitDefaults = Object.fromEntries(portraitKeys.map((k) => [k, 0])) as PortraitValues
export type Landmarks = { faces: Point[][]; bodies: Point[][] }
export type PortraitEdit = {
  values: PortraitPatch
  people: Record<number, PortraitPatch>
  bodies: Record<number, PortraitPatch>
  manual: PortraitKey[]
  landmarks: Landmarks
}
