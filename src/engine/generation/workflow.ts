import type { Variant } from '../../platform/generation'
export const modes = {
  edit: '指令修图',
  fill: '局部重绘',
  insert: '添加物件',
  background: '更换背景',
  extend: '创意扩图',
  draw: '文字生图',
} as const
export type FlowMode = keyof typeof modes
export const regionActions = {
  replace: '局部替换',
  remove: '消除杂物',
  restore: '修复破损',
} as const
export type RegionTask = keyof typeof regionActions
export const regions = {
  all: '全图',
  brush: '手动画笔',
  background: '背景',
  person: '人物',
  clothing: '衣服',
  sky: '天空',
  hair: '头发',
  skin: '皮肤',
} as const
export type Selection = keyof typeof regions
export const ratios = {
  '1:1': 1,
  '3:2': 1.5,
  '2:3': 2 / 3,
  '4:5': 0.8,
  '5:4': 1.25,
  '16:9': 16 / 9,
  '9:16': 9 / 16,
}
export const sides = { all: '四周', left: '左侧', right: '右侧', top: '上方', bottom: '下方' }
export type Placement = { x: number; y: number; size: number }
export const defaultPlacement: Placement = { x: 0.76, y: 0.72, size: 0.24 }
export type Workflow = {
  name: string
  mode: FlowMode
  variant: Variant
  region: Selection
  prompt: string
  negative: string
  resolution: 512 | 768 | 1024 | 1280
  aspect: keyof typeof ratios
  steps: number
  cfg: number
  seed: number
  random: boolean
  side: keyof typeof sides
  extend: number
  feather: number
  blend: number
  placement?: Placement
  regionTask?: RegionTask
}
export const defaults: Workflow = {
  name: '自然光调整',
  mode: 'edit',
  variant: 'turbo',
  region: 'all',
  prompt:
    '将现有光线调整为柔和的窗边自然光，减轻生硬的阴影。保留人物身份、五官、姿势、服饰、背景和构图，保持真实的摄影质感。',
  negative: '',
  resolution: 1024,
  aspect: '3:2',
  steps: 25,
  cfg: 1,
  seed: 42,
  random: true,
  side: 'all',
  extend: 25,
  feather: 5,
  blend: 100,
}

type Template = Pick<Workflow, 'name' | 'mode' | 'region' | 'prompt'> & Partial<Workflow>
const templates: Template[] = [
  { ...defaults },
  {
    name: '服装换色',
    mode: 'edit',
    region: 'clothing',
    prompt: '把人物的上衣改为浅天蓝色，保留原本的版型、走线、纽扣与布料纹理。其他部位保持不变。',
  },
  {
    name: '衣物去褶皱',
    mode: 'edit',
    region: 'clothing',
    prompt: '轻柔熨平衣物上杂乱的小褶皱，保留自然垂坠、布料纹理、图案、领口与轮廓。',
  },
  {
    name: '晚霞天空',
    mode: 'edit',
    region: 'sky',
    prompt: '把蓝天换成浅粉色的傍晚霞光，远处云朵边缘带有柔和的淡金色。保持云层质感和原始构图。',
    feather: 0,
  },
  {
    name: '添加花饰',
    mode: 'insert',
    region: 'all',
    aspect: '1:1',
    prompt: '一枝带两片绿叶的白色山茶花，花瓣边缘细节清楚，自然柔和的侧光，写实摄影，整枝花完整入镜。',
  },
  {
    name: '擦除杂物',
    mode: 'fill',
    regionTask: 'remove',
    feather: 2,
    region: 'brush',
    prompt: '清除选中区域内的杂物，延续周围真实背景的纹理、线条、光影与景深。不要添加新物体。',
  },
  {
    name: '局部替换',
    mode: 'fill',
    regionTask: 'replace',
    feather: 3,
    region: 'brush',
    prompt:
      '在选中位置生成几朵自然生长的小白花，花茎下端藏于草丛，匹配周围的景深、现场光线和透视。不要出现花束或花瓶。',
  },
  {
    name: '手持物替换',
    mode: 'fill',
    regionTask: 'replace',
    region: 'brush',
    feather: 2,
    prompt: '将手里的物件换成一小束奶白色郁金香，花茎自然握在原来的手中，保留手指的遮挡、握姿与原始光线。',
  },
  {
    name: '移除飞鸟',
    mode: 'fill',
    regionTask: 'remove',
    region: 'brush',
    feather: 2,
    prompt: '移除涂抹处的飞鸟和残影，按周围天空的色彩渐变和云层纹理自然补齐。',
  },
  {
    name: '建筑修复',
    mode: 'fill',
    regionTask: 'restore',
    region: 'brush',
    feather: 3,
    prompt:
      '修复墙面的破损、裂纹和脱皮，延续周围墙面原有材质、颜色、墙缝走向与透视，保留原本的阴影和自然旧化。',
  },
  {
    name: '道具修复',
    mode: 'fill',
    regionTask: 'restore',
    region: 'brush',
    feather: 2,
    prompt: '修复选中道具上的划痕、破口或磨损，根据相邻完好部分还原材质、图案与轮廓，保留反光和接触阴影。',
  },
  {
    name: '影棚布景',
    feather: 0,
    mode: 'background',
    region: 'background',
    prompt: '把背景替换为浅灰米色无缝影棚背景，左上方有柔和侧光，轻微的自然渐变。保留前景人物和发丝。',
  },
  {
    name: '户外婚礼',
    feather: 0,
    mode: 'background',
    region: 'background',
    prompt:
      '将背景替换为自然光下的户外婚礼草坪，远处是白色花拱与浅色座椅，背景轻微虚化。保留近处人物及轮廓，没有额外人物。',
  },
  {
    name: '延展画面',
    mode: 'extend',
    region: 'all',
    prompt: '向画面边缘自然延伸原有环境和光影，补全边缘裁切的景物，保持原有透视和构图，不新增人物。',
  },
  {
    name: '生成背景素材',
    mode: 'draw',
    region: 'all',
    prompt:
      '清晨的自然光洒在一面米色石灰墙上，左边是一扇透光的白色纱帘窗，柔和的橄榄树影，留白、写实摄影、无人。',
  },
  {
    name: '鞋面去污',
    mode: 'fill',
    regionTask: 'restore',
    region: 'brush',
    feather: 2,
    prompt:
      '去掉鞋面上的泥点、灰渍和轻微擦痕。按周围干净部分恢复原本的颜色与皮革或织物质感，保留鞋带、缝线、标志、自然弯折和反光。',
  },
  {
    name: '裙摆平整',
    mode: 'fill',
    regionTask: 'restore',
    region: 'brush',
    feather: 3,
    prompt:
      '理顺裙摆上挤压出的杂乱折痕，让布料沿原来的方向自然垂落。保留设计褶裥、蕾丝花纹、纱层透明感、裙边轮廓、脚部遮挡和落地阴影。',
  },
  {
    name: '去摩尔纹',
    mode: 'fill',
    regionTask: 'restore',
    region: 'brush',
    feather: 2,
    prompt:
      '消除拍摄产生的彩色摩尔纹、干涉条带与波浪状伪色。参照相邻正常区域还原真实的细密纹理，保留原有的条纹、格纹、印花、文字与明暗起伏。',
  },
  {
    name: '补草地',
    mode: 'fill',
    regionTask: 'restore',
    region: 'brush',
    feather: 3,
    prompt:
      '用周围同一片草地自然补齐裸土与斑秃处。延续草叶的朝向、疏密、大小、远近虚实和黄绿变化，保留已有光斑与投影，避免重复排列或新增花朵。',
  },
  {
    name: '沙滩清理',
    mode: 'fill',
    regionTask: 'remove',
    region: 'brush',
    feather: 2,
    prompt:
      '清除选中的沙滩杂物及其投影，沿周围的沙粒、波纹和干湿分界自然补齐。保持海岸线走向、水面反光、浪花边缘和人物的接触阴影。',
  },
  {
    name: '老照片修复',
    mode: 'edit',
    region: 'all',
    feather: 0,
    blend: 80,
    prompt:
      '轻柔修复老照片中的灰尘、细小划痕、污点和折痕。保留原有黑白或彩色影调、年代质感、自然颗粒与构图。保持人物身份、五官、年龄和表情，不美颜，不上色，不编造缺失的面部细节或文字。',
  },
]
export const workflows = templates.map<Workflow>((p) => ({ ...defaults, ...p }))
export const templateFor = (mode: FlowMode) => workflows.find((t) => t.mode === mode)!
export type FlowEntry = { mode: FlowMode; regionTask?: RegionTask; initialTemplate?: string }
export function startWorkflow({ mode, regionTask, initialTemplate }: FlowEntry): Workflow {
  const requested = initialTemplate === '墙面修复' ? '建筑修复' : initialTemplate
  const exact = workflows.find((t) => t.mode === mode && t.name === requested)
  if (exact) return exact
  if (mode === 'fill' && regionTask) {
    const preset = { replace: '手持物替换', remove: '擦除杂物', restore: '建筑修复' }[regionTask]
    return workflows.find((t) => t.mode === 'fill' && t.name === preset) ?? templateFor('fill')
  }
  return templateFor(mode)
}

export function regionTaskOf(w: Workflow): RegionTask {
  return w.regionTask ?? (w.name === '擦除杂物' ? 'remove' : 'replace')
}

export function allowsReference(w: Workflow) {
  return w.mode !== 'draw' && (w.mode !== 'fill' || regionTaskOf(w) !== 'remove')
}

export function chooseRegionTask(w: Workflow, regionTask: RegionTask) {
  const row = startWorkflow({ mode: 'fill', regionTask })
  return { ...chooseMode(w, 'fill'), regionTask, name: row.name, prompt: row.prompt, feather: row.feather }
}
export const sampling = (w: Workflow) =>
  w.variant !== 'standard' ? { steps: 8, cfg: 1 } : { steps: w.steps, cfg: w.cfg }
export const newSeed = () => crypto.getRandomValues(new Uint32Array(1))[0]
export function hasMask(w: Workflow) {
  return w.mode === 'fill' || w.mode === 'background' || (w.mode === 'edit' && w.region !== 'all')
}

export function chooseMode(w: Workflow, mode: FlowMode) {
  const row = templateFor(mode)
  const { placement: _prior, regionTask: _task, ...rest } = w
  return {
    ...rest,
    name: row.name,
    mode,
    region: row.region,
    prompt: row.prompt,
    feather: row.feather,
    aspect: row.aspect,
    ...(row.regionTask && { regionTask: row.regionTask }),
  }
}

// A portable recipe is a closed set of data. Loading it cannot change the
// runtime, execute nodes, request a network resource or recover a photo path.
function record(value: unknown, keys: string[]): value is Record<string, unknown> {
  return (
    !!value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.keys(value).length === keys.length &&
    keys.every((k) => Object.hasOwn(value, k))
  )
}
function text(s: unknown, n: number): s is string {
  return typeof s === 'string' && s.length <= n && !/[\0-\x08\x0b\x0c\x0e-\x1f]/.test(s)
}
function validWorkflow(v: unknown): v is Workflow {
  const positioned = !!v && typeof v === 'object' && Object.hasOwn(v, 'placement')
  const local = !!v && typeof v === 'object' && Object.hasOwn(v, 'regionTask')
  const fields = Object.keys(defaults)
  if (positioned) fields.push('placement')
  if (local) fields.push('regionTask')
  if (!record(v, fields)) return false
  const row = v as Workflow
  if (
    local &&
    (row.mode !== 'fill' ||
      typeof row.regionTask !== 'string' ||
      !Object.hasOwn(regionActions, row.regionTask))
  )
    return false
  if (positioned) {
    const p = row.placement
    if (
      row.mode !== 'insert' ||
      !p ||
      !record(p, ['x', 'y', 'size']) ||
      ![p.x, p.y, p.size].every((n) => Number.isFinite(n) && n >= 0 && n <= 1) ||
      p.size < 0.04
    )
      return false
  }
  const int = (n: number, lo: number, hi: number) => Number.isSafeInteger(n) && n >= lo && n <= hi
  return (
    text(row.name, 40) &&
    !!row.name.trim() &&
    !/[<>:"/\\|?*\r\n]/.test(row.name) &&
    text(row.prompt, 1800) &&
    !!row.prompt.trim() &&
    text(row.negative, 700) &&
    (row.variant === 'turbo' || row.variant === 'turbo4' || row.variant === 'standard') &&
    (['mode', 'region', 'aspect', 'side'] as const).every((key) => typeof row[key] === 'string') &&
    Object.hasOwn(modes, row.mode) &&
    Object.hasOwn(regions, row.region) &&
    Object.hasOwn(ratios, row.aspect) &&
    Object.hasOwn(sides, row.side) &&
    [512, 768, 1024, 1280].includes(row.resolution) &&
    typeof row.random === 'boolean' &&
    int(row.steps, 4, 40) &&
    Number.isFinite(row.cfg) &&
    row.cfg >= 1 &&
    row.cfg <= 6 &&
    int(row.seed, 0, 4294967295) &&
    int(row.blend, 0, 100) &&
    int(row.feather, 0, 48) &&
    int(row.extend, 5, 100) &&
    (row.mode === 'edit' || row.region === templateFor(row.mode).region)
  )
}
export function saveWorkflow(workflow: Workflow) {
  if (!validWorkflow(workflow)) throw Error('请检查工作流名称、指令和采样参数')
  return JSON.stringify({ format: 'ImageStride Workflow', version: 1, workflow }, null, 2)
}
export function readWorkflow(data: string): Workflow {
  if (data.length > 24576) throw Error('工作流文件超出大小限制')
  const value = JSON.parse(data.replace(/^\uFEFF/, '')) as unknown
  if (
    !record(value, ['format', 'version', 'workflow']) ||
    value.format !== 'ImageStride Workflow' ||
    value.version !== 1 ||
    !validWorkflow(value.workflow)
  )
    throw Error('请使用有效的 ImageStride 工作流文件')
  return value.workflow
}
export const isolatedRegion = (w: Workflow) =>
  w.mode === 'background' || (w.mode === 'edit' && ['sky', 'clothing', 'background'].includes(w.region))

export function instruction(w: Workflow, hasReference: boolean, isolated = true) {
  if (!w.prompt.trim()) throw Error('请先填写修图指令或场景描述')
  if (w.mode === 'fill') {
    const target = {
      replace:
        '替换选区里的原物件，保留相邻部分的遮挡关系、人物手指和姿态，让新物件匹配原图光影、比例和透视。',
      remove: '移除选区内的目标，无痕还原被遮挡的背景。保持景深、纹理与光照连续，不要添加新物件。',
      restore: '修复选区内的瑕疵，沿用相邻材质、纹理、曲线与结构，不改变原有造型和透视。',
    }
    const reference =
      hasReference && allowsReference(w)
        ? w.regionTask === 'restore'
          ? '<image3> 只提供修复材质和细节参考，不要复制其背景。'
          : '<image3> 只提供新物件的外形、颜色和纹理参考，不要复制其背景。'
        : ''
    return (
      '编辑原照片 <image1>，<image2> 是与照片对齐的黑白选区，只修改白色位置。' +
      reference +
      (w.regionTask ? target[w.regionTask] : '') +
      w.prompt.trim() +
      ' 输出与原照片同一构图的完整写实照片，不显示黑白选区、标记或边框。'
    )
  }
  if (w.mode === 'insert') {
    const reference = hasReference ? '参考图仅用于确定物件外观，移除原有背景。' : ''
    return (
      'This is an RGBA image with transparency. ' +
      reference +
      w.prompt.trim() +
      ' 只绘制一个独立的物件，主体完整，周围留出透明空间。The image has alpha channel and the background is transparent.'
    )
  }
  if (isolated && isolatedRegion(w)) {
    const lead =
      w.region === 'clothing'
        ? 'Edit only the original clothing layer. '
        : w.region === 'sky'
          ? 'Change the colors of the existing sky layer. '
          : '画布中只包含背景层。'
    const ref = hasReference ? '只编辑 <image1>，<image2> 只作风格参考。' : ''
    return (
      'This is an RGBA image with transparency. ' +
      lead +
      ref +
      w.prompt.trim() +
      ' 只改不透明的区域，保持原有尺寸、位置和轮廓，保留全部透明区域，不添加人物。Keep the input alpha channel unchanged. Transparent pixels must remain transparent.'
    )
  }
  const target =
    w.mode === 'background'
      ? '只替换背景，保持前景人物的大小、位置、轮廓与发型。'
      : w.mode === 'edit' && w.region !== 'all'
        ? '仅修改' + regions[w.region] + '区域，保持人物身份、姿态与背景不变。'
        : ''
  const prefix = hasReference ? '以 <image1> 为待编辑的原照片，<image2> 只用作风格或内容参考。' : ''
  return prefix + target + w.prompt.trim()
}
export type Step = 'source' | 'region' | 'prompt' | 'model' | 'mix'
export function stepsFor(w: Workflow): Step[] {
  if (w.mode === 'draw') return ['prompt', 'model', 'mix']
  return [
    'source',
    ...(hasMask(w) || w.mode === 'extend' || w.mode === 'insert' ? ['region' as const] : []),
    'prompt',
    'model',
    'mix',
  ]
}
