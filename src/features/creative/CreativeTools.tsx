import { useState, type ReactNode } from 'react'
import {
  Footprints,
  Grid2X2,
  Images,
  Palmtree,
  Sprout,
  Scissors,
  ArrowUpRight,
  Blend,
  Brush,
  Building2,
  Bird,
  ContactRound,
  Eraser,
  Expand,
  Flower2,
  Focus,
  ImagePlus,
  Lasso,
  Layers,
  Paintbrush,
  Palette,
  ScanFace,
  ScanSearch,
  Search,
  Shirt,
  Sparkles,
  Stamp,
  SunMedium,
  WandSparkles,
  Wrench,
  X,
  CloudSun,
  Wallpaper,
  type LucideIcon,
} from 'lucide-react'
import { creativeLinks, type CreativeLink } from './shortcuts'
import type { FlowEntry } from '../../engine/generation/workflow'
import type { Panel } from '../editor/Adjust'
import type { HealingMode } from '../../engine/healing/stroke'
import './creative-tools.css'

type Group = '消除' | '修复' | '衣物' | '场景' | '人像'
type Tool = {
  group: Group
  icon: LucideIcon
  label: string
  hint: string
  keywords?: string
  run: (() => void) | FlowEntry
}
type Props = {
  ready: boolean
  launch: (entry: FlowEntry) => void
  panel: (value: Panel) => void
  repair: (mode: HealingMode) => void
  light: (tab: 'lighting' | 'lens') => void
  noise: () => void
  match: () => void
  detail: ReactNode
}

const groups = ['全部', '消除', '修复', '衣物', '场景', '人像'] as const
export default function CreativeTools({ ready, launch, panel, repair, light, noise, match, detail }: Props) {
  const [group, select] = useState<(typeof groups)[number]>('全部')
  const [query, search] = useState('')
  const link = (group: Group, icon: LucideIcon, id: CreativeLink, hint: string): Tool => {
    const { name, entry, keywords } = creativeLinks[id]
    return { group, icon, label: name, hint, keywords, run: entry }
  }
  const list: Tool[] = [
    link('消除', Flower2, 'replaceObject', '手持物换花 · 参考图'),
    link('消除', Bird, 'removeBird', '补全云层和天空'),
    {
      group: '消除',
      icon: Eraser,
      label: '智能消除',
      hint: '周围取样 · 快速修补',
      run: () => repair('remove'),
    },
    link('消除', Brush, 'erase', '涂抹杂物或路人'),
    link('修复', Building2, 'restoreWall', '破损墙面和裂缝'),
    link('修复', Wrench, 'restoreProp', '恢复物件表面'),
    { group: '修复', icon: Lasso, label: '修补', hint: '圈选并拖动取样', run: () => repair('patch') },
    { group: '修复', icon: Stamp, label: '仿制图章', hint: '按 Alt 设置取样点', run: () => repair('clone') },
    link('修复', Grid2X2, 'moire', '消减干涉条纹'),
    link('修复', Images, 'oldPhoto', '褪色、折痕和划痕'),
    link('修复', Sprout, 'grass', '修补枯草与裸土'),
    link('修复', Palmtree, 'beach', '清除脚印和杂物'),
    { group: '衣物', icon: Shirt, label: '衣物精修', hint: '去皱 · 提白 · 去尘', run: () => panel('衣物') },
    link('衣物', Palette, 'changeOutfit', '保留版型和衣领'),
    link('衣物', Paintbrush, 'smoothClothes', '重绘褶皱和布料'),
    {
      group: '衣物',
      icon: Blend,
      label: '本地换色',
      hint: '衣物色彩 · 保留纹理',
      keywords: '衣服调色 染色 服装',
      run: () => panel('衣物'),
    },
    link('衣物', Footprints, 'shoes', '保留鞋面光泽'),
    link('衣物', Scissors, 'skirt', '整理裙边和褶皱'),
    link('场景', CloudSun, 'changeSky', '天空换色 · 发丝保护'),
    {
      group: '场景',
      icon: Wallpaper,
      label: '更换背景',
      hint: '影棚布景 · 透明层',
      run: { mode: 'background' },
    },
    {
      group: '场景',
      icon: ImagePlus,
      label: '添加物件',
      hint: '透明花饰 · 自由放置',
      run: { mode: 'insert' },
    },
    { group: '场景', icon: Expand, label: '创意扩图', hint: '保留原画面', run: { mode: 'extend' } },
    {
      group: '场景',
      icon: SunMedium,
      label: '光影重塑',
      hint: '环境、窗影和补光',
      run: () => light('lighting'),
    },
    { group: '场景', icon: Focus, label: '镜头虚化', hint: '焦点和光斑', run: () => light('lens') },
    { group: '场景', icon: WandSparkles, label: '指令修图', hint: '文字描述或参考图', run: { mode: 'edit' } },
    { group: '场景', icon: Sparkles, label: '文字生图', hint: '根据描述创建新图', run: { mode: 'draw' } },
    {
      group: '人像',
      icon: ScanFace,
      label: '人像精修',
      hint: '肤色、五官和体态',
      keywords: '美颜 皮肤 瑕疵 磨皮 瘦脸 瘦身 身形',
      run: () => panel('人像'),
    },
    {
      group: '人像',
      icon: Layers,
      label: '一键出片',
      hint: '整套人像预设',
      keywords: '推荐预设 婚礼 体态 合照 组合',
      run: () => panel('预设'),
    },
    { group: '人像', icon: ContactRound, label: '人物匹配', hint: '跨照片同步', run: match },
    {
      group: '人像',
      icon: ScanSearch,
      label: '细节降噪',
      hint: '查看 100% 细节',
      keywords: '去噪 噪点 RAW 锐化 亮度 颜色',
      run: noise,
    },
  ]
  const term = query.trim().toLowerCase()
  const matches = (value: string) => term.split(/\s+/u).every((word) => value.toLowerCase().includes(word))
  const filtered = list.filter((t) =>
    term
      ? matches(
          [t.group, t.label, t.hint, t.keywords, typeof t.run === 'function' ? '' : 'AI 千问'].join(' '),
        )
      : group === '全部' || group === t.group,
  )
  const showDetail =
    !!detail && (term ? matches('修复 AI 超清 放大 超分 清晰 2x') : group === '全部' || group === '修复')
  return (
    <section className="ct-library" aria-label="创意工具">
      <div className="ct-filter">
        <label>
          <Search size={14} />
          <input
            type="search"
            placeholder="搜索工具"
            aria-label="搜索创意工具"
            value={query}
            onChange={(e) => search(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return
              if (e.key === 'Enter' && filtered.length === 1) {
                e.preventDefault()
                const run = filtered[0].run
                if (ready || (typeof run !== 'function' && run.mode === 'draw')) {
                  if (typeof run === 'function') run()
                  else launch(run)
                }
                return
              }
              if (e.key === 'Escape' && query) {
                e.stopPropagation()
                search('')
              }
            }}
          />
          {query && (
            <button aria-label="清除工具搜索" onClick={() => search('')}>
              <X size={14} />
            </button>
          )}
        </label>
        <div>
          {groups.map((g) => (
            <button
              key={g}
              aria-pressed={!term && g === group}
              onClick={() => {
                search('')
                select(g)
              }}
            >
              {g}
            </button>
          ))}
        </div>
      </div>
      <div className="ct-items">
        {!filtered.length && !showDetail && <p role="status">未找到相关工具</p>}
        {groups.slice(1).map((g) => {
          const rows = filtered.filter((t) => t.group === g)
          if (!rows.length) return null
          return (
            <section key={g}>
              <h4>
                {g}
                {rows.some((t) => typeof t.run !== 'function') && (
                  <small>
                    <i /> 本机千问
                  </small>
                )}
              </h4>
              <div className="ct-grid">
                {rows.map(({ label, icon: Icon, hint, run }) => {
                  const local = typeof run === 'function'
                  return (
                    <button
                      key={label}
                      className={local ? 'ct-tool' : 'ct-tool ct-model'}
                      aria-label={label}
                      title={hint + (local ? '' : ' · 需要本机生成模型，点开始后运行')}
                      disabled={!ready && (local || run.mode !== 'draw')}
                      onClick={() => (typeof run === 'function' ? run() : launch(run))}
                    >
                      <span>
                        <Icon size={16} />
                        <b>{label}</b>
                        {!local && <ArrowUpRight size={12} />}
                      </span>
                      <small>{hint}</small>
                    </button>
                  )
                })}
              </div>
            </section>
          )
        })}
      </div>
      {showDetail && detail}
    </section>
  )
}
