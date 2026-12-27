import type { FlowMode } from '../../engine/generation/workflow.ts'

export type Example = { label: string; reverse?: boolean }
type Details = { example: Example; description: string; keywords: string }

// Illustrations belong to the six local templates. Personal workflows can
// share any of their names without inheriting unrelated examples or keywords.
export const details: Record<FlowMode, Details> = {
  edit: {
    example: { label: '光影重塑' },
    description: '柔化生硬阴影，调整画面中的窗光与人像光线。',
    keywords: '光影 逆光 曝光 补光 影调 图生图',
  },
  fill: {
    example: { label: '仿制图章' },
    description: '涂出要更改的范围，描述希望出现的物件。默认在草丛中补上小花。',
    keywords: '替换 场景 局部重绘 生成填充 生成式填充',
  },
  insert: {
    example: { label: '添加物件' },
    description: '生成透明物件，直接在照片上调整位置和大小。',
    keywords: '场景 素材 透明层 放置 添加物品 添加物体 花朵',
  },
  background: {
    example: { label: '更换背景', reverse: true },
    description: '让人物保留在原处，将身后的场景换成柔和的影棚背景。',
    keywords: '替换 场景 透明层 换背景 抠图',
  },
  extend: {
    example: { label: '创意扩图' },
    description: '向画面外扩展背景，给主体和构图留出更多空间。',
    keywords: '场景 保留原画面 扩展',
  },
  draw: {
    example: { label: '文字生图' },
    description: '描述场景与光线，指定画幅，独立生成一张新图。无需导入照片。',
    keywords: '场景 素材 文字生成 文生图',
  },
}
