import { modified, type Photo } from '../../core/model.ts'

export type Mark = Partial<Pick<Photo, 'flag' | 'rejected' | 'stars' | 'label'>>
export type FilmView = { filter: string; sort: string }
export const defaults: FilmView = { filter: '全部照片', sort: '导入顺序' }
export const badgeLabels = { raw: 'RAW 标识', edited: '修图状态', exported: '导出状态', copy: '虚拟副本标识' }
export type Badge = keyof typeof badgeLabels
export type BadgeOptions = Record<Badge, boolean>
export function readBadges(raw: string | null): BadgeOptions {
  const options: BadgeOptions = { raw: true, edited: true, exported: true, copy: true }
  if (!raw || raw.length > 256) return options
  try {
    const source = JSON.parse(raw)
    for (const key of Object.keys(options) as Badge[]) {
      if (typeof source?.[key] === 'boolean') options[key] = source[key]
    }
  } catch {
    // Show every status if preferences are unreadable.
  }
  return options
}

export const kept = (p: Photo) => p.flag && !p.rejected
export const neutral = (p: Photo) => !p.flag && !p.rejected

export const colors: Record<string, string> = {
  红: '#ed7675',
  黄: '#ffc954',
  绿: '#87c480',
  蓝: '#79acff',
  紫: '#b58ddd',
}
export const filters: Record<string, (p: Photo) => boolean> = {
  全部照片: () => true,
  RAW: (p) => !!p.raw,
  虚拟副本: (p) => !!p.copyOf,
  ...Object.fromEntries(
    Object.keys(colors).map((label) => [label + '色标', (p: Photo) => p.label === label]),
  ),
  留用旗标: kept,
  排除旗标: (p) => !!p.rejected,
  隐藏已排除: (p) => !p.rejected,
  未标旗: neutral,
  未标记: (p) => neutral(p) && !p.stars && !p.label,
  未评分: (p) => !p.stars,
  无色标: (p) => !p.label,
  有星级: (p) => p.stars > 0,
  三星及以上: (p) => p.stars >= 3,
  四星及以上: (p) => p.stars >= 4,
  五星: (p) => p.stars === 5,
  已编辑: (p) => modified(p.edit),
  未编辑: (p) => !modified(p.edit),
  已导出: (p) => p.exported,
  未导出: (p) => !p.exported,
}
const names = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' })
export const sorters: Record<string, (a: Photo, b: Photo) => number> = {
  导入顺序: () => 0,
  文件名升序: (a, b) => names.compare(a.name, b.name),
  文件名降序: (a, b) => names.compare(b.name, a.name),
  星级从高到低: (a, b) => b.stars - a.stars,
  星级从低到高: (a, b) => a.stars - b.stars,
}

export function parseView(raw: string | null): FilmView {
  try {
    if (!raw || raw.length > 256) return defaults
    const result = JSON.parse(raw)
    const filter = result?.filter === '已标旗' ? '留用旗标' : result?.filter
    const valid = (value: unknown, options: object) =>
      typeof value === 'string' && Object.hasOwn(options, value)
    return {
      filter: valid(filter, filters) ? filter : defaults.filter,
      sort: valid(result?.sort, sorters) ? result.sort : defaults.sort,
    }
  } catch {
    return defaults
  }
}

export function displayOrder(photos: Photo[], { filter, sort }: FilmView) {
  const items = photos.filter(filters[filter])
  return sort === defaults.sort ? items : items.sort(sorters[sort])
}

type KeyInput = Pick<KeyboardEvent, 'key' | 'code' | 'altKey' | 'ctrlKey' | 'metaKey' | 'shiftKey'>
export function markFromKey(event: KeyInput, active: Photo): Mark | undefined {
  if (event.ctrlKey || event.altKey || event.metaKey) return
  const k = event.key.toLowerCase()
  if (k === 'p') return { flag: !kept(active) }
  if (k === 'x') return { rejected: !active.rejected }
  if (k === 'u') return { flag: false, rejected: false }
  // Shift+1 normally produces '!' on a physical keyboard. Follow the key
  // position so holding Shift can invert auto-advance for just this mark.
  const digit = event.shiftKey ? (/^(?:Digit|Numpad)([0-9])$/.exec(event.code)?.[1] ?? event.key) : event.key
  if (/^[0-5]$/.test(digit)) return { stars: Number(digit) }
  if (/^[6-9]$/.test(digit)) return { label: Object.keys(colors)[Number(digit) - 6] }
}

export function selectedCopies(visible: Photo[], selected: Set<string>, contextId?: string) {
  const ids = visible.filter((photo) => selected.has(photo.id)).map((photo) => photo.id)
  return ids.length > 1 && (!contextId || ids.includes(contextId)) ? ids : []
}

export type MarkPlan = { ids: string[]; next?: string; title: string; changes: Mark }

// The marked photo can immediately disappear or move to a new row. Capture a
// successor *before* changing metadata and never wrap into reviewed pictures.
export function planMark(
  visible: Photo[],
  selected: Set<string>,
  anchor: string,
  changes: Mark,
  bulk: boolean,
  auto: boolean,
  shift: boolean,
): MarkPlan | undefined {
  const at = visible.findIndex((p) => p.id === anchor)
  if (at < 0) return
  const group = bulk && selected.has(anchor) ? visible.filter((p) => selected.has(p.id)) : [visible[at]]
  const many = group.length > 1
  // P and X toggle their own flag. U clears both, even in a mixed selection.
  // Rating and color never affect flags, and legacy photos omit rejected.
  let action = changes.stars !== undefined ? '星级评分' : '设置色标'
  if (changes.flag === false && changes.rejected === false) {
    action = '清除旗标'
  } else if (changes.rejected !== undefined) {
    const rejected = many ? !group.every((p) => p.rejected) : changes.rejected
    changes = { flag: false, rejected }
    action = rejected ? '标为排除' : '取消排除'
  } else if (changes.flag !== undefined) {
    const flag = many ? !group.every(kept) : changes.flag
    changes = { flag, rejected: false }
    action = flag ? '标为留用' : '取消留用'
  }
  return {
    ids: group.map((p) => p.id),
    next: !many && auto !== shift ? visible[at + 1]?.id : undefined,
    title: many ? action + ' · ' + group.length + ' 张' : action,
    changes,
  }
}

export function galleryStep(key: string, count: number, index: number, columns: number) {
  if (!count) return
  if (key === 'Home') return 0
  if (key === 'End') return count - 1
  if (key !== 'ArrowDown' && key !== 'ArrowUp') return
  if (index < 0) return 0
  const stride = Math.max(1, columns)
  if (key === 'ArrowUp') return Math.max(0, index - stride)
  // In an incomplete final row, choose the nearest available image.
  return Math.min(count - 1, index + stride)
}
