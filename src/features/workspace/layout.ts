export type Edge = 'left' | 'right'
export type ToolEdge = Edge | 'top'
export type FilmEdge = ToolEdge | 'bottom'
export type PanelEdge = Edge | 'floating'
export type ShelfEdge = Edge | 'auto'
export type Part = 'tools' | 'panel' | 'film' | 'presets'
export type Size = { width: number; height: number }
export type Point = { x: number; y: number }
export type Box = Size & Point

// Zero for a resizable dimension means "follow the window". Stored sizes
// describe the user's choice, never a temporary clamp on a smaller screen.
export type Layout = {
  tools: ToolEdge
  toolNames: boolean
  hideTools: boolean
  panel: PanelEdge
  external: boolean
  collapsed: boolean
  panelWidth: number
  order: string[]
  film: FilmEdge
  filmCollapsed: boolean
  filmHeight: number
  filmWidth: number
  presets: ShelfEdge
  showPresets: boolean
  presetWidth: number
  floating: Box
}

export const names = { tools: '工具栏', panel: '参数面板', film: '胶片条', presets: '预设面板' }
export const positions = {
  tools: ['left', 'top', 'right'],
  panel: ['left', 'right', 'floating'],
  film: ['left', 'bottom', 'right', 'top'],
  presets: ['left', 'auto', 'right'],
} as const
export const labels = {
  left: '左侧',
  right: '右侧',
  top: '顶部',
  bottom: '底部',
  floating: '浮动',
  auto: '自动',
}

export const standard: Layout = {
  tools: 'left',
  toolNames: false,
  hideTools: false,
  panel: 'right',
  external: false,
  collapsed: false,
  panelWidth: 0,
  order: [],
  film: 'bottom',
  filmCollapsed: false,
  filmHeight: 0,
  filmWidth: 0,
  presets: 'left',
  showPresets: false,
  presetWidth: 0,
  floating: { x: 0.97, y: 0.12, width: 372, height: 640 },
}

export const starters: { title: string; hint: string; value: Layout }[] = [
  { title: '标准', hint: '左侧工具，右侧参数，底部选片', value: standard },
  { title: '竖片', hint: '胶片条放在左侧，保留画布高度', value: { ...standard, film: 'left' } },
  {
    title: '大画布',
    hint: '收起参数和胶片，保留工具与分类',
    value: { ...standard, collapsed: true, filmCollapsed: true },
  },
  {
    title: '横排',
    hint: '工具和名称在上方，适合宽幅照片',
    value: { ...standard, tools: 'top', toolNames: true },
  },
]
export const workspaceKey = 'imagestride.workspace.v1'
export type Saved = { name: string; value: Layout }
export type Preferences = { edit: Layout; saved: Saved[] }

function valid<T extends string>(key: unknown, options: readonly T[], fallback: T): T {
  return options.includes(key as T) ? (key as T) : fallback
}
export function clamp(n: number, min: number, max: number) {
  return Math.max(min, Math.min(max, n))
}
export function isSide(side: string): side is Edge {
  return side === 'left' || side === 'right'
}
const number = (v: unknown, min: number, max: number, fallback: number) =>
  typeof v === 'number' && Number.isFinite(v) ? clamp(v, min, max) : fallback
const px = (v: unknown, max: number) => Math.round(number(v, 0, max, 0))
const object = (v: unknown): Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
export function cleanName(raw: string) {
  return raw
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, '')
    .trim()
    .slice(0, 32)
}
function parseLayout(raw: unknown): Layout {
  const l = object(raw),
    box = object(l.floating),
    d = standard.floating
  return {
    tools: valid(l.tools, positions.tools, standard.tools),
    toolNames: l.toolNames === true,
    hideTools: l.hideTools === true,
    panel: valid(l.panel, positions.panel, standard.panel),
    external: l.external === true,
    collapsed: l.collapsed === true,
    panelWidth: px(l.panelWidth, 600),
    filmHeight: px(l.filmHeight, 250),
    filmWidth: px(l.filmWidth, 280),
    film: valid(l.film, positions.film, standard.film),
    filmCollapsed: l.filmCollapsed === true,
    presets: valid(l.presets, positions.presets, standard.presets),
    showPresets: l.showPresets === true,
    presetWidth: px(l.presetWidth, 460),
    order: Array.isArray(l.order)
      ? [
          ...new Set(
            l.order
              .slice(0, 48)
              .filter((s): s is string => typeof s === 'string' && s.length > 0 && s.length <= 16),
          ),
        ]
      : [],
    floating: {
      x: number(box.x, 0, 1, d.x),
      y: number(box.y, 0, 1, d.y),
      width: Math.round(number(box.width, 318, 600, d.width)),
      height: Math.round(number(box.height, 350, 4096, d.height)),
    },
  }
}
export function readPreferences(text?: string | null): Preferences {
  let prefs: Record<string, unknown> = {}
  try {
    prefs = object(JSON.parse(text || '{}'))
  } catch {
    /* Ignore damaged UI preferences, not the library. */
  }
  const saved: Saved[] = []
  if (Array.isArray(prefs.saved)) {
    const named = new Set<string>()
    for (const row of prefs.saved) {
      const { name, value } = object(row)
      if (typeof name !== 'string' || !value || typeof value !== 'object') continue
      const clean = cleanName(name)
      if (!clean || named.has(clean)) continue
      saved.push({ name: clean, value: parseLayout(value) })
      named.add(clean)
    }
  }
  return { edit: parseLayout(prefs.edit), saved }
}
export function saveLayout(prev: Preferences, name: string, value: Layout) {
  const clean = cleanName(name)
  if (!clean) return prev
  return { ...prev, saved: [{ name: clean, value }, ...prev.saved.filter((item) => item.name !== clean)] }
}
export function sameLayout(a: Layout, b: Layout) {
  return (Object.keys(standard) as (keyof Layout)[]).every((k) =>
    k === 'order'
      ? a.order.length === b.order.length && a.order.every((v, i) => v === b.order[i])
      : k === 'floating'
        ? (['x', 'y', 'width', 'height'] as const).every((axis) => a.floating[axis] === b.floating[axis])
        : a[k] === b[k],
  )
}

export function dockPatch(l: Layout, part: Part, to: string): Partial<Layout> {
  switch (part) {
    case 'tools':
      return { tools: valid(to, positions.tools, l.tools), hideTools: false }
    case 'panel':
      return { panel: valid(to, positions.panel, l.panel), external: false }
    case 'film':
      return { film: valid(to, positions.film, l.film) }
    case 'presets':
      return { presets: valid(to, positions.presets, l.presets), showPresets: true }
  }
}
