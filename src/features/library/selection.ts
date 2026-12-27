import { modified, type Photo } from '../../core/model.ts'

export type Mark = Pick<Photo, 'favorite' | 'label'>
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

export const kept = (p: Photo) => p.favorite === true

export function setFavorite(photo: Photo, value: boolean): Photo {
  return kept(photo) === value ? photo : { ...photo, favorite: value }
}

export function applyMark(photo: Photo, mark: Mark): Photo {
  const row = mark.favorite === undefined ? photo : setFavorite(photo, mark.favorite)
  return mark.label === undefined || mark.label === row.label ? row : { ...row, label: mark.label }
}

export const colors: Record<string, string> = {
  红: '#ed7675',
  黄: '#ffc954',
  绿: '#87c480',
  蓝: '#79acff',
  紫: '#b58ddd',
}
export const filters: Record<string, (p: Photo) => boolean> = {
  全部照片: () => true,
  已收藏: kept,
  未收藏: (p) => !kept(p),
  RAW: (p) => !!p.raw,
  虚拟副本: (p) => !!p.copyOf,
  ...Object.fromEntries(
    Object.keys(colors).map((label) => [label + '色标', (p: Photo) => p.label === label]),
  ),
  未标记: (p) => !kept(p) && !p.label,
  无色标: (p) => !p.label,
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
  收藏优先: (a, b) => Number(kept(b)) - Number(kept(a)),
  未收藏优先: (a, b) => Number(kept(a)) - Number(kept(b)),
}

export function parseView(raw: string | null): FilmView {
  try {
    if (!raw || raw.length > 256) return defaults
    const result = JSON.parse(raw)
    const valid = (value: unknown, options: object) =>
      typeof value === 'string' && Object.hasOwn(options, value)
    return {
      filter: valid(result?.filter, filters) ? result.filter : defaults.filter,
      sort: valid(result?.sort, sorters) ? result.sort : defaults.sort,
    }
  } catch {
    return defaults
  }
}

export function displayOrder(photos: Photo[], { filter, sort }: FilmView) {
  if (filter === defaults.filter && sort === defaults.sort) return photos
  const items = photos.filter(filters[filter])
  return sort === defaults.sort ? items : items.sort(sorters[sort])
}

type KeyInput = Pick<KeyboardEvent, 'key' | 'code' | 'altKey' | 'ctrlKey' | 'metaKey' | 'shiftKey'>
export function markFromKey(event: KeyInput, active: Photo): Mark | undefined {
  if (event.ctrlKey || event.altKey || event.metaKey) return
  const k = event.key.toLowerCase()
  if (k === 'p') return { favorite: !kept(active) }
  // Shift+6 normally produces '^' on a physical keyboard. Follow the key
  // position so holding Shift can invert auto-advance for just this mark.
  const digit = event.shiftKey ? (/^(?:Digit|Numpad)([0-9])$/.exec(event.code)?.[1] ?? event.key) : event.key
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
  // A mixed selection is first filled. Only a fully saved group is cleared.
  let action = '设置色标'
  if (changes.favorite !== undefined) {
    const favorite = many ? !group.every(kept) : changes.favorite
    changes = { favorite }
    action = favorite ? '收藏照片' : '取消收藏'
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
