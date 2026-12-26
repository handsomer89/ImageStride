import { looks } from '../model.ts'
import { backgroundDefaults } from '../../engine/masks/backdrop.ts'
import { defaultFinish } from '../../engine/finishing/settings.ts'
import { detail, hsl, light, recipe, type LookGroup } from './lookRecipe.ts'
import { oneClickLooks, personalLooks } from './portraitLooks.ts'

export type { LookGroup } from './lookRecipe.ts'

// Only store portable edit parameters. Thumbnails are generated from the current
// picture, never from the catalog author's source image or model outputs.
const paper = (color: string) => ({
  ...backgroundDefaults,
  quality: 'matte' as const,
  color,
  softness: 6,
  clean: 36,
})
const keep = (name: string) => looks.find((p) => p.name === name)!
function grade(shadow: number, highlight: number, amount: number, balance = 0) {
  const v = defaultFinish()
  v.grade.shadows = { hue: shadow, saturation: amount, luminance: 1 }
  v.grade.highlights = { hue: highlight, saturation: Math.round(amount * 0.8), luminance: 0 }
  v.grade.balance = balance
  v.grade.blend = 63
  return v
}
function warmLights() {
  const v = defaultFinish()
  v.selective.yellow.yellow = -12
  v.selective.red.magenta = -5
  v.levels.rgb.gamma = 1.05
  v.post.highlights = -9
  return v
}
export const lookGroups: LookGroup[] = [
  oneClickLooks,
  {
    name: '婚礼跟拍',
    presets: [
      recipe(
        '喜宴正红',
        {
          exposure: 0.28,
          temp: -7,
          tint: -5,
          highlights: -35,
          whites: -9,
          shadows: 26,
          blacks: -4,
          vibrance: 11,
        },
        {
          mixer: hsl({ 红: [2, -12, 6], 橙: [-1, -7, 9], 黄: [-5, -9, 5], 洋红: [9, -12, 2] }),
          curves: {
            rgb: [
              [0, 3],
              [54, 57],
              [143, 150],
              [230, 228],
              [255, 251],
            ],
          },
        },
      ),
      recipe(
        '暖灯纪实',
        { exposure: 0.16, temp: -17, tint: 4, highlights: -26, shadows: 25, contrast: 5, saturation: -4 },
        {
          finish: warmLights(),
          mixer: hsl({ 橙: [-4, -11, 11], 黄: [-9, -23, 4], 绿: [-2, -16, 2] }),
        },
      ),
      recipe(
        '仪式柔光',
        {
          exposure: 0.22,
          shadows: 15,
          highlights: -22,
          blacks: 5,
          tint: 3,
          temp: 7,
          contrast: -6,
          smooth: 13,
          even: 18,
          brighten: 11,
        },
        {
          portrait: { oilControl: 27, lipColor: 13, eyeBags: 19, toothTone: 14 },
          lighting: light('soften', 24),
        },
      ),
      recipe(
        '闪光直出',
        {
          exposure: -0.12,
          contrast: 12,
          whites: 6,
          highlights: -37,
          shadows: 11,
          blacks: -8,
          temp: 4,
          sharpness: 8,
        },
        {
          mixer: hsl({ 红: [-4, -7, 4], 橙: [-2, -4, 8], 蓝: [9, -5, -5] }),
        },
      ),
      recipe(
        '合影补光',
        { shadows: 24, highlights: -19, whites: 3, contrast: 4, vibrance: 9 },
        { lighting: light('fill', 30) },
      ),
      recipe(
        '高感夜宴',
        { exposure: 0.25, highlights: -33, shadows: 24, blacks: -7, vibrance: 12, saturation: -4, tint: -3 },
        {
          develop: detail({
            luminance: 33,
            luminanceDetail: 63,
            colorNoise: 45,
            colorDetail: 48,
            colorSmoothness: 59,
            amount: 24,
            radius: 0.9,
            masking: 68,
          }),
          mixer: hsl({ 红: [0, -10, 3], 橙: [-3, -4, 8], 黄: [-5, -18, 2] }),
        },
      ),
    ],
  },
  ...personalLooks,
  {
    name: '肤质肤色',
    presets: [
      keep('人像精修'),
      recipe(
        '轻修留纹',
        { even: 16, brighten: 7 },
        { portrait: { frequency: 26, lowFrequency: 11, highFrequency: 14, neutralGray: 13 } },
      ),
      recipe(
        '素颜透亮',
        { smooth: 18, even: 28, brighten: 20 },
        {
          portrait: {
            rosy: 11,
            eyesLight: 18,
            teeth: 12,
            darkCircles: 22,
            eyeBags: 20,
            irisLight: 12,
            lipColor: 11,
          },
        },
      ),
      recipe(
        '控油留亮',
        { even: 8 },
        { portrait: { oilControl: 57, foreheadLines: 23, browLines: 20, neutralGray: 17 } },
      ),
      recipe(
        '眼神与微笑',
        { brighten: 8 },
        {
          portrait: {
            eyeLines: 20,
            sclera: 15,
            irisLight: 20,
            catchlight: 29,
            smileLines: 24,
            smileLinesRight: 24,
            teeth: 14,
            toothTone: 17,
            toothDetail: 11,
            lipLines: 18,
            lipGloss: 16,
          },
        },
      ),
      recipe(
        '自然祛瑕',
        { even: 12 },
        {
          portrait: { acne: 46, spots: 27, textureKeep: 58, darkCircles: 17 },
          repair: { mode: 'classic', protect: true },
        },
      ),
      recipe(
        '匀肤留光',
        { even: 10, brighten: 6 },
        { complexion: { strength: 46, texture: 66 }, portrait: { neutralGray: 20, highFrequency: 9 } },
      ),
      recipe(
        '近景精修',
        { even: 10, brighten: 8 },
        {
          portrait: {
            acne: 58,
            spots: 36,
            textureKeep: 38,
            darkCircles: 19,
            teeth: 14,
            eyesLight: 17,
            frequency: 21,
          },
          repair: { mode: 'hybrid', protect: true },
          complexion: { strength: 49, texture: 62 },
        },
      ),
    ],
  },
  {
    name: '婚纱',
    presets: [
      recipe(
        '晨雾白纱',
        {
          exposure: 0.32,
          highlights: -44,
          whites: -8,
          blacks: 10,
          shadows: 24,
          contrast: -16,
          tint: 5,
          temp: 3,
          saturation: -11,
        },
        {
          curves: {
            rgb: [
              [0, 9],
              [56, 60],
              [148, 157],
              [221, 217],
              [255, 249],
            ],
          },
        },
      ),
      recipe(
        '花园誓言',
        { shadows: 20, blacks: 4, highlights: -26, temp: 10, vibrance: 17, brighten: 15, even: 12 },
        {
          mixer: hsl({ 橙: [-2, -8, 10], 黄: [12, -9, 6], 绿: [-14, -28, 16], 青: [-6, -8, 11] }),
        },
      ),
      recipe(
        '法式香槟',
        {
          temp: 18,
          tint: 6,
          exposure: 0.11,
          highlights: -28,
          shadows: 8,
          blacks: 4,
          grain: 8,
          saturation: -14,
        },
        {
          finish: grade(17, 47, 8, 20),
          curves: {
            blue: [
              [0, 7],
              [79, 80],
              [184, 178],
              [255, 243],
            ],
          },
        },
      ),
      recipe(
        '暮色头纱',
        {
          temp: -6,
          contrast: 19,
          highlights: -26,
          shadows: -6,
          whites: 11,
          blacks: -12,
          vignette: 19,
          saturation: -8,
        },
        {
          lighting: light('rim', 31),
        },
      ),
      recipe(
        '海边礼服',
        { temp: 4, shadows: 19, highlights: -38, whites: 9, vibrance: 15, contrast: 8 },
        {
          mixer: hsl({ 青: [-8, 13, 8], 蓝: [-17, 6, -12], 橙: [0, 2, 7] }),
        },
      ),
    ],
  },
  {
    name: '写真',
    presets: [
      keep('奶油柔光'),
      recipe(
        '清冷肖像',
        { temp: -18, tint: 4, contrast: 12, highlights: -22, shadows: 14, blacks: -3, saturation: -10 },
        {
          finish: grade(214, 36, 10, 14),
          mixer: hsl({ 红: [-6, 0, 6], 橙: [-2, -5, 12], 蓝: [-10, -12, 7] }),
        },
      ),
      recipe(
        '暖棕人像',
        { temp: 15, tint: 5, contrast: 9, highlights: -15, shadows: 8, blacks: 4, even: 16, brighten: 15 },
        {
          mixer: hsl({ 红: [7, -7, -2], 黄: [-14, -28, -5], 绿: [-25, -38, -13], 蓝: [14, -26, -16] }),
        },
      ),
      recipe(
        '窗边午后',
        { temp: 4, shadows: 13, highlights: -16, whites: 6, blacks: -6, saturation: -8 },
        { lighting: light('window', 38) },
      ),
    ],
  },
  {
    name: '旅拍',
    presets: [
      keep('原野清风'),
      keep('落日余温'),
      recipe(
        '海盐汽水',
        { temp: -9, tint: 1, exposure: 0.21, highlights: -32, shadows: 25, blacks: 6, vibrance: 23 },
        {
          mixer: hsl({ 绿: [25, -19, 4], 青: [11, 21, 12], 蓝: [-24, 9, 10], 橙: [-4, -5, 14] }),
        },
      ),
      recipe(
        '雪岭留白',
        { exposure: 0.26, temp: -6, whites: 12, highlights: -30, shadows: 9, contrast: 14, vibrance: 10 },
        {
          develop: detail({ texture: 14, dehaze: 9, clarity: 6 }),
        },
      ),
      recipe(
        '逆光远行',
        { shadows: 37, highlights: -47, contrast: 11, blacks: -9, vibrance: 18, temp: 8 },
        {
          curves: {
            rgb: [
              [0, 4],
              [38, 48],
              [107, 116],
              [204, 207],
              [255, 250],
            ],
          },
        },
      ),
    ],
  },
  {
    name: '自然生态',
    presets: [
      recipe(
        '林间绿意',
        { exposure: 0.1, highlights: -28, shadows: 19, blacks: -5, vibrance: 10, tint: 3 },
        {
          softExposure: true,
          mixer: hsl({ 黄: [6, -8, 4], 绿: [-4, 8, 6], 青: [-7, -5, 0] }),
          develop: detail({ texture: 12, clarity: 6, dehaze: 5 }),
        },
      ),
      recipe(
        '飞羽留纹',
        { highlights: -31, shadows: 15, whites: -6, blacks: -4, vibrance: 8 },
        {
          develop: detail({
            luminance: 19,
            luminanceDetail: 77,
            colorNoise: 32,
            amount: 42,
            radius: 0.7,
            sharpenDetail: 45,
            masking: 68,
            texture: 11,
          }),
        },
      ),
      recipe(
        '花卉微距',
        { exposure: 0.13, highlights: -23, shadows: 10, vibrance: 9, saturation: -3 },
        {
          softExposure: true,
          mixer: hsl({ 红: [0, -8, 4], 绿: [0, -12, -4], 洋红: [0, -6, 4] }),
          develop: detail({ texture: 14, amount: 28, radius: 0.7, masking: 54 }),
        },
      ),
      recipe(
        '山湖通透',
        { exposure: 0.08, temp: -3, highlights: -28, shadows: 22, whites: 6, blacks: -5, vibrance: 11 },
        {
          softExposure: true,
          mixer: hsl({ 青: [-6, 7, 3], 蓝: [-5, 4, -6] }),
          develop: detail({ dehaze: 13, clarity: 9, texture: 7, amount: 16, masking: 62 }),
        },
      ),
    ],
  },
  {
    name: '胶片',
    presets: [
      keep('初秋胶片'),
      keep('青橙电影'),
      keep('冷调日记'),
      recipe(
        '琥珀夜色',
        { exposure: -0.19, temp: 19, contrast: 22, highlights: -31, shadows: 6, grain: 24, vignette: 27 },
        {
          finish: grade(231, 35, 16, -8),
          curves: {
            blue: [
              [0, 15],
              [75, 80],
              [154, 147],
              [255, 231],
            ],
            red: [
              [0, 4],
              [98, 95],
              [197, 210],
              [255, 255],
            ],
          },
        },
      ),
      recipe(
        '胶卷褪色',
        { shadows: 7, blacks: 7, highlights: -16, saturation: -18, grain: 32, temp: 9, tint: -4 },
        {
          curves: {
            rgb: [
              [0, 21],
              [58, 55],
              [138, 145],
              [205, 211],
              [255, 242],
            ],
            blue: [
              [0, 11],
              [130, 127],
              [255, 249],
            ],
          },
        },
      ),
    ],
  },
  {
    name: '儿童与新生儿',
    presets: [
      recipe(
        '晴天游乐场',
        { exposure: 0.13, temp: 6, shadows: 19, highlights: -19, vibrance: 29, contrast: 6 },
        {
          mixer: hsl({ 红: [2, -4, 8], 橙: [-2, -6, 10], 黄: [5, 5, 7], 绿: [-9, 4, 8] }),
        },
      ),
      recipe('棉花云朵', {
        exposure: 0.29,
        contrast: -13,
        highlights: -27,
        shadows: 21,
        blacks: 9,
        temp: 5,
        tint: 2,
        saturation: -8,
      }),
      recipe(
        '暖阳午睡',
        { exposure: 0.14, temp: 10, highlights: -22, shadows: 14, blacks: 5, contrast: -8 },
        {
          mixer: hsl({ 红: [3, -14, 5], 橙: [2, -11, 8], 黄: [-3, -13, 3] }),
        },
      ),
      recipe(
        '糖果日记',
        { exposure: 0.18, tint: 6, temp: -4, vibrance: 26, contrast: -5, shadows: 23 },
        {
          curves: {
            rgb: [
              [0, 8],
              [92, 91],
              [182, 192],
              [255, 250],
            ],
          },
        },
      ),
    ],
  },
  {
    name: '证件照',
    presets: [
      recipe('自然证件', { exposure: 0.12, shadows: 20, highlights: -20, contrast: 6, sharpness: 16 }),
      recipe(
        '白底证件',
        { exposure: 0.12, shadows: 15, highlights: -15, sharpness: 13 },
        { background: paper('#ffffff') },
      ),
      recipe(
        '蓝底证件',
        { exposure: 0.1, shadows: 14, highlights: -14, sharpness: 13 },
        { background: paper('#438edb') },
      ),
      recipe(
        '红底证件',
        { exposure: 0.1, shadows: 14, highlights: -14, sharpness: 13 },
        { background: paper('#c21f28') },
      ),
    ],
  },
  {
    name: '全家福',
    presets: [
      recipe(
        '团圆暖意',
        {
          exposure: 0.16,
          temp: 11,
          tint: 2,
          contrast: 6,
          shadows: 14,
          highlights: -17,
          even: 16,
          brighten: 13,
        },
        {
          mixer: hsl({ 红: [3, -8, 3], 橙: [-1, -5, 5], 黄: [-5, -6, 0] }),
        },
      ),
      recipe(
        '礼堂合照',
        {
          exposure: 0.19,
          temp: -7,
          shadows: 17,
          highlights: -28,
          vibrance: 13,
          sharpness: 18,
          even: 10,
          brighten: 9,
        },
        {
          portrait: { teeth: 11, eyesLight: 16, darkCircles: 18 },
        },
      ),
    ],
  },
  {
    name: '黑白',
    presets: [
      keep('经典黑白'),
      recipe(
        '银盐暗房',
        { saturation: -100, contrast: 29, highlights: -17, shadows: 9, grain: 25, sharpness: 21 },
        {
          curves: {
            rgb: [
              [0, 4],
              [52, 43],
              [121, 128],
              [202, 209],
              [255, 249],
            ],
          },
        },
      ),
      recipe('高调灰阶', {
        saturation: -100,
        exposure: 0.44,
        whites: 17,
        highlights: -24,
        shadows: 36,
        blacks: 6,
        contrast: -10,
      }),
      recipe('舞台剪影', {
        saturation: -100,
        exposure: -0.23,
        whites: 19,
        highlights: -13,
        shadows: -31,
        blacks: -22,
        contrast: 29,
        vignette: 27,
      }),
    ],
  },
  {
    name: '静物与空间',
    presets: [
      recipe('餐桌自然光', {
        exposure: 0.21,
        temp: 9,
        shadows: 16,
        highlights: -23,
        vibrance: 22,
        contrast: 9,
        sharpness: 15,
      }),
      recipe(
        '商品本色',
        { exposure: 0.12, highlights: -21, shadows: 12, whites: 8, blacks: -7 },
        {
          develop: detail({ amount: 39, radius: 0.8, masking: 45, texture: 15 }),
        },
      ),
      recipe(
        '建筑晴空',
        { contrast: 13, highlights: -34, shadows: 29, vibrance: 12, blacks: -8 },
        {
          develop: detail({ clarity: 13, dehaze: 8, texture: 8 }),
          mixer: hsl({ 蓝: [-6, 8, -11], 青: [8, -3, 1], 黄: [0, -17, 6] }),
        },
      ),
    ],
  },
]
