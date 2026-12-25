export type Point = { x: number; y: number; visibility?: number }
export type Skin = {
  acne: number
  spots: number
  darkCircles: number
  teeth: number
  eyesLight: number
  rosy: number
  textureKeep?: number
}
export type Shape = {
  slimFace: number
  jaw: number
  chin: number
  forehead: number
  eyeSize: number
  eyeDistance: number
  eyeTilt: number
  noseWidth: number
  noseLength: number
  mouthSize: number
  smile: number
  slimFaceRight?: number
  jawRight?: number
  eyeSizeRight?: number
  eyeTiltRight?: number
}
export type Body = {
  slimBody: number
  waist: number
  shoulders: number
  arms: number
  legs: number
  legLength: number
}
export type PortraitValues = Required<Skin & Shape & Body>
export type PortraitKey = keyof PortraitValues
export type PortraitPatch = Partial<PortraitValues>

export const portraitDefaults: PortraitValues = {
  acne: 0,
  spots: 0,
  darkCircles: 0,
  teeth: 0,
  eyesLight: 0,
  rosy: 0,
  slimFace: 0,
  jaw: 0,
  chin: 0,
  forehead: 0,
  eyeSize: 0,
  eyeDistance: 0,
  eyeTilt: 0,
  noseWidth: 0,
  noseLength: 0,
  mouthSize: 0,
  smile: 0,
  textureKeep: 0,
  slimFaceRight: 0,
  jawRight: 0,
  eyeSizeRight: 0,
  eyeTiltRight: 0,
  slimBody: 0,
  waist: 0,
  shoulders: 0,
  arms: 0,
  legs: 0,
  legLength: 0,
}
export const keyNames: Record<PortraitKey, string> = {
  acne: '祛痘',
  spots: '祛斑',
  darkCircles: '淡化黑眼圈',
  teeth: '牙齿美白',
  eyesLight: '眼睛提亮',
  rosy: '肤色红润',
  slimFace: '瘦脸',
  jaw: '收下颌',
  chin: '下巴长度',
  forehead: '额头高度',
  eyeSize: '眼睛大小',
  eyeDistance: '眼间距',
  eyeTilt: '眼尾上扬',
  noseWidth: '瘦鼻翼',
  noseLength: '鼻子长度',
  mouthSize: '嘴巴大小',
  smile: '微笑',
  textureKeep: '质感保留',
  slimFaceRight: '瘦脸 · 右',
  jawRight: '收下颌 · 右',
  eyeSizeRight: '眼睛大小 · 右',
  eyeTiltRight: '眼尾上扬 · 右',
  slimBody: '一键瘦身',
  waist: '瘦腰',
  shoulders: '肩宽收窄',
  arms: '瘦手臂',
  legs: '瘦腿',
  legLength: '长腿',
}
export const portraitKeys = Object.keys(keyNames) as PortraitKey[]
export const pairs: Partial<Record<PortraitKey, PortraitKey>> = {
  slimFace: 'slimFaceRight',
  jaw: 'jawRight',
  eyeSize: 'eyeSizeRight',
  eyeTilt: 'eyeTiltRight',
}
export const skinKeys: PortraitKey[] = [
  'acne',
  'spots',
  'darkCircles',
  'teeth',
  'eyesLight',
  'rosy',
  'textureKeep',
]
export const shapeKeys: PortraitKey[] = [
  'slimFace',
  'jaw',
  'chin',
  'forehead',
  'eyeSize',
  'eyeDistance',
  'eyeTilt',
  'noseWidth',
  'noseLength',
  'mouthSize',
  'smile',
]
export const bodyKeys: (keyof Body)[] = ['slimBody', 'waist', 'shoulders', 'arms', 'legs', 'legLength']
export type Landmarks = { faces: Point[][]; bodies: Point[][] }
export type PortraitEdit = {
  values: PortraitPatch
  people: Record<number, PortraitPatch>
  bodies: Record<number, PortraitPatch>
  manual: PortraitKey[]
  landmarks: Landmarks
}
