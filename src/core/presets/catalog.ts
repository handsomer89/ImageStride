import previews from '../../assets/presetPreviews.json' with { type: 'json' }
import { looks } from '../model.ts'
import { recipe, type LookGroup } from './lookRecipe.ts'
import { gentleSkin, groupPortrait } from './portraitLooks.ts'

export type { LookGroup } from './lookRecipe.ts'

const whiteDress = recipe(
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
)

const keep = (name: keyof typeof previews.after) => looks.find((p) => p.name === name)!
// Keep the versioned hub address with its recipe when reordering the list.
const starters = [
  [groupPortrait, 'group-portrait', '人像 合照 全家福 婚礼 肤色 降噪 衣物 补光'],
  [gentleSkin, 'natural-skin', '人像 肤色 自然 磨皮 皮肤纹理'],
  [keep('人像精修'), 'beauty', '人像 写真 肤色 磨皮 提亮'],
  [whiteDress, 'clean-white', '婚纱 婚礼 白纱 柔光 低对比 高光'],
  [keep('落日余温'), 'warm-sunset', '日落 夕阳 暖调 逆光 户外 旅拍'],
  [keep('奶油柔光'), 'cream', '奶油 人像 暖调 柔光 日系 清新'],
  [keep('经典黑白'), 'black-white', '黑白 单色 纪实 街拍 对比度'],
] as const

// Each effect was applied independently at 100% to the bundled summer.png.
// All pairs share one before image. Opening the book needs no photo or model.
const after: Record<string, string> = previews.after
const images = new Map(
  Object.entries(previews.byDigest).map(([digest, name]) => [digest, name ? after[name] : previews.before]),
)
export function starterImage(digest: string) {
  return images.get(digest)
}

export const lookGroups: LookGroup[] = [
  {
    name: '一键出片',
    presets: starters.map(([preset, id, keywords]) => ({
      ...preset,
      keywords: keywords.split(' '),
      hubCode: 'IS2.P.' + id + '.1',
      preview: { before: previews.before, after: after[preset.name] },
    })),
  },
]
