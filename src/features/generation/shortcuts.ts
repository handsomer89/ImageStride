import type { FlowEntry } from '../../engine/generation/workflow.ts'

// The category browser and global search enter exactly the same workflow.
type Target = { name: string; keywords: string; entry: FlowEntry }
export const generationLinks = {
  replaceObject: {
    name: '局部替换',
    keywords: '创成式填充 生成式填充 手持物替换 花束 换花 参考图 点击选物 点选 换东西',
    entry: { mode: 'fill', regionTask: 'replace' },
  },
  restoreWall: {
    name: '建筑修复',
    keywords: '墙面修复 墙体 美化 破损 补墙 裂缝',
    entry: { mode: 'fill', regionTask: 'restore' },
  },
  removeBird: {
    name: '移除飞鸟',
    keywords: '天空 飞鸟 小鸟 消除 清除 去掉',
    entry: { mode: 'fill', initialTemplate: '移除飞鸟' },
  },
  restoreProp: {
    name: '道具修复',
    keywords: '物体 局部美化 物品 划痕 破口',
    entry: { mode: 'fill', initialTemplate: '道具修复' },
  },
  changeSky: {
    name: '晚霞天空',
    keywords: '换天空 云层 颜色 天空换色',
    entry: { mode: 'edit', initialTemplate: '晚霞天空' },
  },
  changeOutfit: {
    name: '服装换色',
    keywords: '衣服 换装 更换衣物颜色',
    entry: { mode: 'edit', initialTemplate: '服装换色' },
  },
  smoothClothes: {
    name: 'AI 衣物去皱',
    keywords: '祛褶皱 衣服精修 衣物去褶皱 熨平',
    entry: { mode: 'edit', initialTemplate: '衣物去褶皱' },
  },
  shoes: {
    name: '鞋面去污',
    keywords: '鞋子祛污 鞋子去污 擦鞋 污渍 皮鞋',
    entry: { mode: 'fill', initialTemplate: '鞋面去污' },
  },
  skirt: {
    name: '裙摆平整',
    keywords: '裙子 婚纱 整理裙摆 顺滑',
    entry: { mode: 'fill', initialTemplate: '裙摆平整' },
  },
  moire: {
    name: '去摩尔纹',
    keywords: '祛摩尔纹 条纹 织物 衣服 摩尔纹',
    entry: { mode: 'fill', initialTemplate: '去摩尔纹' },
  },
  grass: {
    name: '补草地',
    keywords: '草坪 枯草 草地修复 补草',
    entry: { mode: 'fill', initialTemplate: '补草地' },
  },
  beach: {
    name: '沙滩清理',
    keywords: '沙滩美化 海滩 脚印 砂砾',
    entry: { mode: 'fill', initialTemplate: '沙滩清理' },
  },
  oldPhoto: {
    name: '老照片修复',
    keywords: '旧照 老相片 褪色 折痕',
    entry: { mode: 'edit', initialTemplate: '老照片修复' },
  },
  erase: {
    name: '生成式消除',
    keywords: '移除路人 AI祛路人 去掉路人 路人消除 去除杂物 擦除杂物',
    entry: { mode: 'fill', regionTask: 'remove' },
  },
} satisfies Record<string, Target>

export type GenerationLink = keyof typeof generationLinks
function mapLinks<T>(value: (target: Target) => T) {
  return Object.fromEntries(
    Object.entries(generationLinks).map(([id, target]) => [id, value(target)]),
  ) as Record<GenerationLink, T>
}
export const generationSearch = mapLinks(({ name, keywords }) => [name, keywords])
export const generationActions = (launch: (entry: FlowEntry) => void) =>
  mapLinks(
    ({ entry }) =>
      () =>
        launch(entry),
  )
