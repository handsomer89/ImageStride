import type { ModelId } from '../platform/modelTypes'

type Choice = { id: string; label: string; requires: ModelId[]; description: string }
type Feature = { name: string; title: string; choices: Choice[]; fast: string }
const choice = (id: string, label: string, requires: ModelId[], description: string): Choice => ({
  id,
  label,
  requires,
  description,
})

// The first entry is the quality preset. File size is never used to
// choose a model. Each feature has its own explicit fallbacks.
export const strategies: Feature[] = [
  {
    name: 'faces',
    title: '人脸定位',
    fast: 'base',
    choices: [
      choice(
        'group',
        '合照增强',
        ['face', 'yunet'],
        'YuNet 分区搜索小脸，再用 MediaPipe 定位五官。适合合影和人像远景。',
      ),
      choice('base', '基础定位', ['face'], 'MediaPipe 整图定位，适合单人近景。多人和远景可能漏检。'),
    ],
  },
  {
    name: 'pose',
    title: '全身美型',
    fast: 'lite',
    choices: [
      choice(
        'heavy',
        '精细姿态',
        ['pose-heavy'],
        'MediaPipe Heavy 用于复杂姿态。13 张样片中 8 张可调整身形，侧身漏检可换轻量版。',
      ),
      choice(
        'lite',
        '轻量姿态',
        ['pose-lite'],
        'MediaPipe Lite 体积小，适合批量预览。13 张样片中 7 张可调整身形。',
      ),
    ],
  },
  {
    name: 'repair',
    title: '面部祛瑕',
    fast: 'classic',
    choices: [
      choice(
        'neural',
        'AI 祛瑕',
        ['face', 'abpn'],
        '双 U-Net 检测并修补，下巴红痘处理较明显。默认保留深色痣。',
      ),
      choice('hybrid', '混合', ['face', 'abpn'], '同一模型配合经典算法，保留更多原始纹理。'),
      choice('classic', '经典', ['face'], '用局部红点和色斑对比修补，处理快，可能误修痣或雀斑。'),
    ],
  },
  {
    name: 'tone',
    title: '自动美肤',
    fast: 'classic',
    choices: [
      choice('neural', 'AI 匀肤', ['face', 'smooth'], '自然美肤时校正面部不均匀的明暗与肤色，支持肌理保留。'),
      choice(
        'classic',
        '基础匀肤',
        ['face'],
        '自然美肤时按肤色平滑、提亮。无需匀肤模型，可能影响背景的相似颜色。',
      ),
    ],
  },
  {
    name: 'texture',
    title: '自然美肤 · 磨皮',
    fast: 'smooth',
    choices: [
      choice('frequency', '高低频', ['face'], '按面部肤色分离高低频，柔化明暗不均，保留细纹。适合近景人像。'),
      choice('neutral', '中性灰', ['face'], '减弱斑驳光影，保留细节和肤色差异，适合自然妆感。'),
      choice('smooth', '质感磨皮', ['face'], '用肤色范围平滑细小杂点，耗时少。相近颜色也可能受到影响。'),
    ],
  },
  {
    name: 'match',
    title: '跨照片人物匹配',
    fast: 'manual',
    choices: [
      choice(
        'sface',
        '智能匹配',
        ['face', 'sface'],
        'SFace 在本机找出相似头像。模糊或多个候选交给你核对，人脸特征只在本次匹配中使用。',
      ),
      choice(
        'manual',
        '只手选',
        ['face'],
        '只定位各张照片中的人脸，由你挑选要同步的头像。适合多人相像、侧脸或面部遮挡。',
      ),
    ],
  },
  {
    name: 'cutout',
    title: '人物与背景',
    fast: 'semantic',
    choices: [
      choice(
        'biref',
        '通用抠图',
        ['biref'],
        'BiRefNet 分离主体和随身物品，适合礼服、深色衣物和花束。未安装时优先使用已有的精细抠图。',
      ),
      choice(
        'matte',
        '精细抠图',
        ['matte'],
        'MODNet 保留发丝和半透明边缘。已安装智能选区时，结合人物分区补全衣物，再沿原片轮廓修正。',
      ),
      choice('biref-lite', '轻量抠图', ['biref-lite'], 'BiRefNet Lite 用较小的模型保留主体轮廓，可单独安装。'),
      choice('semantic', '快速分区', ['segment'], '复用六类智能选区，按原片颜色修整轮廓。适合快速选人、改色，细发丝可能遗漏。'),
    ],
  },
  {
    name: 'depth',
    title: '光影与景深',
    fast: 'depth',
    choices: [
      choice(
        'depth-full',
        '全精度',
        ['depth-full'],
        'Depth Anything V2 Small FP32，保留完整精度。测试机推理进程占用约 541 MiB 显存。',
      ),
      choice(
        'depth',
        '轻量版',
        ['depth'],
        '同一模型的 FP16 版。样片深度平均只差 0.05 个灰阶，实测约 396 MiB。',
      ),
    ],
  },
  {
    name: 'noise',
    title: '一键降噪',
    fast: 'manual',
    choices: [
      choice(
        'drunet',
        'DRUNet',
        ['drunet'],
        '合成噪声测试中保留细纹较好，适合高感照片。测试机 1220 万像素约 3.4 秒，CPU 耗时较长。',
      ),
      choice(
        'denoise',
        'NAFNet',
        ['denoise'],
        '实拍噪声训练，效果更柔和，测试机 1220 万像素约 2.9 秒。建议按 100% 检查纹理。',
      ),
      choice('manual', '快速降噪', [], '根据 ISO 和画面估计亮度与颜色降噪，适合快速调节和低内存设备。'),
    ],
  },
  {
    name: 'upscale',
    title: '二倍超清',
    fast: 'quick',
    choices: [
      choice(
        'detail',
        'Real-ESRGAN',
        ['detail'],
        '恢复发丝、睫毛和边缘，建议 65% 起步。过高时可能生成不自然的细节。',
      ),
      choice(
        'quick',
        'QuickSRNet',
        ['quick'],
        '轻量超分，建议强度 35。测试机 1080p 放大到 4K 约 1.1 秒，Real-ESRGAN 约 2.3 秒。',
      ),
      choice(
        'bicubic',
        '双三次',
        [],
        '使用相邻像素插值放大两倍，不生成额外细节。适合图形、文字和希望保留原有质感的照片。',
      ),
    ],
  },
]
export type Preferences = Record<string, string>
export function presetPreferences(fast = false): Preferences {
  return Object.fromEntries(strategies.map((f) => [f.name, fast ? f.fast : f.choices[0].id]))
}
// The recommendation is conservative on upgrades. Reuse an equivalent model
// already on disk instead of pulling the other variant without a need.
export function reuseModels(ids: ModelId[], ready: (id: ModelId) => boolean): ModelId[] {
  const alternatives: ModelId[][] = [
    ['pose-lite', 'pose-heavy'],
    ['detail', 'quick'],
    ['denoise', 'drunet'],
    ['matte', 'biref', 'biref-lite'],
  ]
  return [
    ...new Set(
      ids.map((id) => {
        if (ready(id)) return id
        return alternatives.find((group) => group.includes(id))?.find(ready) ?? id
      }),
    ),
  ]
}

// Automatic profiles only change defaults for future actions. Existing
// higher-quality models stay usable, and a stored manual profile always wins.
export function automaticPreferences(tier: 'light' | 'standard', ready: (id: ModelId) => boolean) {
  const result = presetPreferences()
  if (!ready('biref')) result.cutout = ready('biref-lite') && !ready('matte') ? 'biref-lite' : 'matte'
  if (!ready('drunet')) result.noise = 'denoise'
  const light = tier === 'light'
  if (!ready('pose-heavy') && (light || ready('pose-lite'))) result.pose = 'lite'
  if (!ready('depth-full') && (light || ready('depth'))) result.depth = 'depth'
  if (!ready('detail') && (light || ready('quick'))) result.upscale = 'quick'
  return result
}

export function cleanPreferences(value: unknown) {
  const result = presetPreferences()
  if (!value || typeof value !== 'object') return result
  for (const feature of strategies) {
    const id = (value as Preferences)[feature.name]
    if (feature.choices.some((c) => c.id === id)) result[feature.name] = id
  }
  return result
}
export function resolveChoice(name: string, preferences: Preferences, ready: (id: ModelId) => boolean) {
  const feature = strategies.find((f) => f.name === name)
  if (!feature) throw Error('未知算法')
  const selected = feature.choices.find((c) => c.id === preferences[name]) ?? feature.choices[0]
  const works = (c: Choice) => c.requires.every(ready)
  const active = works(selected) ? selected : feature.choices.find(works)
  return { selected, active, missing: selected.requires.filter((id) => !ready(id)) }
}
export function preferenceModels(preferences: Preferences): ModelId[] {
  return [
    ...new Set(strategies.flatMap((f) => resolveChoice(f.name, preferences, () => false).selected.requires)),
  ]
}
