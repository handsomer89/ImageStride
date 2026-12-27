import { pairs, type PortraitKey, type PortraitPatch, type PortraitValues, type Shape } from './types.ts'

export type FaceStyle = { name: string; hint: string; values: Partial<Shape> }
// Hand-tuned combinations of public controls. No identity, age or gender
// classification is needed and no face is changed without a user action.
export const faceStyles: FaceStyle[] = [
  {
    name: '经典',
    hint: '轻收脸颊、放大双眼',
    values: { slimFace: 27, jaw: 10, eyeSize: 18, noseWidth: 9, browHeight: 4, smile: 6 },
  },
  {
    name: '幼态',
    hint: '缩短下庭，放大双眼',
    values: {
      lowerFace: -13,
      chin: -12,
      forehead: 8,
      browHeight: -6,
      eyeSize: 20,
      eyePosition: -7,
      noseSize: -10,
      mouthSize: -6,
    },
  },
  {
    name: '英气',
    hint: '紧致脸部轮廓，强化眉形',
    values: {
      smallFace: 20,
      faceWidth: -8,
      browThickness: 18,
      browDistance: 5,
      browArch: -9,
      eyeWidth: 7,
      noseBridge: 7,
      mouthWidth: 6,
    },
  },
  {
    name: '少年',
    hint: '柔和下颌，略微平眉',
    values: {
      temple: 8,
      cheekbone: 10,
      jaw: 11,
      chinPoint: -7,
      browArch: -9,
      eyePosition: -4,
      noseWidth: 5,
      smile: 9,
    },
  },
  {
    name: '圆脸适用',
    hint: '收窄脸颊，微调下巴',
    values: {
      slimFace: 35,
      cheekbone: 15,
      chinPoint: 15,
      chin: 13,
      vFace: 9,
      browHeight: 5,
      eyeWidth: 10,
      noseLength: 5,
    },
  },
  {
    name: '长脸适用',
    hint: '缩短中庭和下庭，保留脸宽',
    values: {
      midFace: -24,
      lowerFace: -21,
      jawLength: -12,
      chin: -9,
      faceWidth: 6,
      browArch: -5,
      eyeWidth: 10,
      noseLength: -9,
      mouthWidth: 7,
    },
  },
  {
    name: '方脸适用',
    hint: '弱化下颌角和颧骨',
    values: {
      jaw: 35,
      cheekbone: 14,
      chinPoint: 8,
      vFace: 8,
      browArch: 7,
      eyeHeight: 9,
      noseWidth: 6,
      smile: 7,
    },
  },
]

export function faceStylePatch(
  style: FaceStyle,
  percent: number,
  start: PortraitValues,
  available: ReadonlySet<PortraitKey>,
) {
  const patch: PortraitPatch = {}
  const weight = Math.max(0, Math.min(1, percent / 100))
  for (const [key, value] of Object.entries(style.values)) {
    const k = key as keyof Shape
    for (const name of [k, pairs[k]]) {
      if (name && available.has(name)) patch[name] = Math.round(start[name] + (value - start[name]) * weight)
    }
  }
  return patch
}
