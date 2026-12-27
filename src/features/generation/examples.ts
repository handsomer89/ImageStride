// Original illustrative pairs. Each square atlas contains four rows of two
// pairs. Never decode the active photo or start a model to browse the catalog.
export const examples = new Map<string, { sheet: string; index: number }>()
function register(sheet: string, names: string[]) {
  names.forEach((name, index) => examples.set(name, { sheet, index }))
}
register('cleanup', [
  '局部替换',
  '移除飞鸟',
  '智能消除',
  '生成式消除',
  '建筑修复',
  '道具修复',
  '修补',
  '仿制图章',
])
register('restoration', [
  '去摩尔纹',
  '老照片修复',
  '补草地',
  '沙滩清理',
  '衣物精修',
  '服装换色',
  'AI 衣物去皱',
  '本地换色',
])
register('lighting', [
  '鞋面去污',
  '裙摆平整',
  '晚霞天空',
  '更换背景',
  '添加物件',
  '创意扩图',
  '光影重塑',
  '镜头虚化',
])
register('portrait', [
  '指令修图',
  '文字生图',
  '人像精修',
  '一键出片',
  '人物匹配',
  '细节降噪',
  'AI 超清',
  '曝光修复',
])
