import { groups, keys, scaledPreset, type Library, type Preset } from '../model.ts'
import { reservePresetName, uniquePresetName } from '../presetFiles.ts'
import { lookGroups } from './catalog.ts'
import { presetIncludes, presetKeywords } from './capture.ts'
import { keywordSeparators, normalizeKeywords } from './keywords.ts'

export type Part = 'color' | 'portrait'
export type Kind = Part | 'full'
export type Page = 'mine' | 'favorites' | 'recent'
export const orders = {
  added: '添加顺序',
  name: '名称升序',
  reverse: '名称降序',
  recent: '最近使用',
  favorites: '收藏优先',
} as const
export type Order = keyof typeof orders
export type Item = { id: string; preset: Preset; folder: string; index?: number; kind: Kind }
export type Entry = { preset: Preset; folder?: string }
export type Shelf = {
  folders: string[]
  placement: Record<string, string>
  favorites: string[]
  recent: string[]
  list: boolean
  order: Order
}

export const shelfKey = 'ImageStride.PresetShelf.v1'
export const shelfLimit = 1024 * 1024
export const mainFolder = '未分类'
export const folderLimit = 64
export const kindLabels = { color: '色彩', portrait: '人像', full: '全效果' } as const
export const emptyShelf = (): Shelf => ({
  folders: [],
  placement: {},
  favorites: [],
  recent: [],
  list: false,
  order: 'added',
})

export function validLabel(name: unknown): name is string {
  return (
    typeof name === 'string' &&
    !!name.trim() &&
    name.length <= 20 &&
    name === name.trim() &&
    !/[\x00-\x1f\x7f-\x9f<>\\/:|?*"\u202a-\u202e\u2066-\u2069]|\bwww\./i.test(name)
  )
}

// Preserve explicit zeroes when stacking. All frame-wide settings (including
// future optional colour controls) belong to the colour slot. Portrait-only
// effects never replace a colour setting, even at partial strength.
export function partOf(preset: Preset, part: Part): Preset | undefined {
  const {
    name,
    values: source,
    preview: _preview,
    hubCode: _hubCode,
    keywords: _keywords,
    portrait,
    independentSides,
    repair,
    complexion,
    garment,
    guard,
    ...global
  } = preset
  const values: Preset['values'] = {}
  const skin = part === 'portrait'
  for (const k of keys)
    if (groups[4].keys.includes(k) === skin && source[k] !== undefined) values[k] = source[k]
  const settings = skin ? { portrait, independentSides, repair, complexion, garment, guard } : global
  const fields = Object.entries(settings).filter(([, v]) => v !== undefined)
  if (!Object.keys(values).length && !fields.length) return
  return { name, values, ...Object.fromEntries(fields) }
}

export function kindOf(preset: Preset): Kind {
  const portrait = partOf(preset, 'portrait')
  if (portrait) return partOf(preset, 'color') ? 'full' : 'portrait'
  return 'color'
}

export type Slot = { preset: Preset; strength: number }
export function stack(color?: Slot, portrait?: Slot, cropRatio?: number): Preset | undefined {
  function take(slot: Slot | undefined, part: Part) {
    if (!slot || slot.strength <= 0) return
    return partOf(scaledPreset(slot.preset, Math.min(slot.strength, 100)), part)
  }
  // A new combination is opt-in even if one template already crops. Keep
  // applying an individual template independent of this combination policy.
  function frame(preset?: Preset): Preset | undefined {
    if (!preset) return
    if (cropRatio !== undefined) return { ...preset, cropRatio }
    if (preset.cropRatio === undefined) return preset
    const { cropRatio: _ratio, ...rest } = preset
    return presetIncludes(rest).length ? rest : undefined
  }
  const left = take(color, 'color'),
    right = take(portrait, 'portrait')
  if (!left || !right) return frame(left ?? right)
  const trim = (s: string, n: number) =>
    s
      .slice(0, n)
      .replace(/[\ud800-\udbff]$/, '')
      .trim()
  const name = left.name === right.name ? left.name : trim(left.name, 10) + '＋' + trim(right.name, 9)
  return frame({ ...left, ...right, values: { ...left.values, ...right.values }, name })
}

export const recommended: Item[] = lookGroups.flatMap((group) =>
  group.presets.map((preset) => ({
    id: 'r/' + preset.name,
    preset,
    folder: group.name,
    kind: kindOf(preset),
  })),
)

// Seed the editable list exactly once, even if every starter is later deleted.
// The marker lives with the presets, independently of UI state in localStorage.
export function initializePresets(library: Library, shelf: Shelf) {
  if (library.presetEdition === 2) return { library, shelf }
  const existing = new Set(library.presets.map((p) => p.name))
  const extras = recommended.filter((item) => !existing.has(item.preset.name))
  const canGroup = shelf.folders.length < folderLimit || shelf.folders.includes(extras[0]?.folder)
  const seeded = addEntries(
    library.presets,
    shelf,
    canGroup ? extras : extras.map(({ preset }) => ({ preset })),
  )
  return { library: { ...library, presetEdition: 2 as const, presets: seeded.presets }, shelf: seeded.shelf }
}

const localId = (name: string, serial = 0) => 'm/' + serial + '/' + name

// New entries are prepended. Count from the end to keep equal names distinct
// and stable. Shelf operations only need IDs, not the recipe's effects.
function presetIds(presets: Preset[]) {
  const seen = new Map<string, number>()
  const ids = new Array<string>(presets.length)
  for (let index = presets.length - 1; index >= 0; index--) {
    const { name } = presets[index]
    const serial = seen.get(name) ?? 0
    seen.set(name, serial + 1)
    ids[index] = localId(name, serial)
  }
  return ids
}

export function userItems(presets: Preset[], shelf: Shelf): Item[] {
  return presetIds(presets).map((id, index) => {
    const preset = presets[index]
    return { id, preset, index, folder: shelf.placement[id] ?? mainFolder, kind: kindOf(preset) }
  })
}

const byName = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' })

// Sort a view so display changes leave the saved IDs and indices intact.
function orderMine(items: Item[], shelf: Shelf) {
  const rank = (ids: string[]) => {
    const map = new Map(ids.map((id, index) => [id, index]))
    return (id: string) => map.get(id) ?? map.size
  }
  const group = rank(shelf.folders)
  const order = shelf.order
  const priority = order === 'favorites' || order === 'recent' ? rank(shelf[order]) : undefined
  return items.sort((a, b) => {
    const diff = group(a.folder) - group(b.folder)
    if (diff) return diff
    if (priority) return priority(a.id) - priority(b.id)
    if (order === 'name' || order === 'reverse')
      return byName.compare(a.preset.name, b.preset.name) * (order === 'name' ? 1 : -1)
    return 0
  })
}

export function visibleItems(
  page: Page,
  mine: Item[],
  shelf: Shelf,
  kind: Kind | 'all',
  query: string,
  folder = '',
) {
  const terms = query.toLowerCase().split(keywordSeparators).filter(Boolean)
  let items = mine
  if (page === 'favorites' || page === 'recent') {
    const byId = new Map(mine.map((item) => [item.id, item]))
    items = shelf[page].flatMap((id) => byId.get(id) ?? [])
  }
  const result = items.filter((item) => {
    if (page === 'mine' && folder && item.folder !== folder) return false
    if (kind !== 'all' && kind !== item.kind) return false
    if (!terms.length) return true
    const text = [
      item.folder,
      item.preset.name,
      kindLabels[item.kind],
      ...normalizeKeywords(item.preset.keywords),
      presetKeywords(item.preset),
    ]
      .join(' ')
      .toLowerCase()
    return terms.every((term) => text.includes(term))
  })
  return page === 'mine' ? orderMine(result, shelf) : result
}

export function readShelf(json: string | null, presets: Preset[]): Shelf {
  const clean = emptyShelf()
  if (!json || json.length > shelfLimit) return clean
  try {
    const saved = JSON.parse(json)
    if (!saved || typeof saved !== 'object') return clean
    const ids = new Set(presetIds(presets))
    const filtered = (array: unknown, valid: (s: string) => boolean, max: number) =>
      Array.isArray(array)
        ? [...new Set(array.filter((x) => typeof x === 'string' && valid(x)))].slice(0, max)
        : []
    clean.list = saved.list === true
    if (typeof saved.order === 'string' && Object.hasOwn(orders, saved.order))
      clean.order = saved.order as Order
    clean.folders = filtered(saved.folders, (f) => validLabel(f) && f !== mainFolder, folderLimit)
    clean.favorites = filtered(saved.favorites, (id) => ids.has(id), 2000)
    clean.recent = filtered(saved.recent, (id) => ids.has(id), 20)
    for (const id of ids) {
      const folder = saved.placement?.[id]
      if (clean.folders.includes(folder)) clean.placement[id] = folder
    }
  } catch {
    return emptyShelf()
  }
  return clean
}

export function recordUsage(shelf: Shelf, ids: string[]) {
  return { ...shelf, recent: [...new Set([...ids, ...shelf.recent])].slice(0, 20) }
}
export function toggleFavorite(shelf: Shelf, id: string) {
  const favorites = shelf.favorites.includes(id)
    ? shelf.favorites.filter((key) => key !== id)
    : [id, ...shelf.favorites].slice(0, 2000)
  return { ...shelf, favorites }
}

export function changeFolder(
  shelf: Shelf,
  oldName: string | undefined,
  newName: string | undefined,
  position?: number,
): Shelf {
  const { folders } = shelf
  if (!oldName && !newName) throw Error('请填写分类名称')
  if (oldName !== undefined && !folders.includes(oldName)) throw Error('未找到该分类')
  if (newName !== undefined) {
    if (!validLabel(newName) || newName === mainFolder)
      throw Error('请填写 1–20 字的分类名称，避开路径符号和链接。')
    if (folders.some((f) => f !== oldName && f.toLowerCase() === newName.toLowerCase()))
      throw Error('分类名称已存在')
    if (!oldName && folders.length >= folderLimit) throw Error('最多可新建 64 个分类')
  }
  const placement = { ...shelf.placement }
  for (const [id, f] of Object.entries(placement)) {
    if (f !== oldName) continue
    if (newName) placement[id] = newName
    else delete placement[id]
  }
  const next = oldName
    ? folders.flatMap((f) => (f === oldName ? (newName ?? []) : f))
    : [newName!, ...folders]
  if (newName && position !== undefined) {
    if (!Number.isInteger(position) || position < 0 || position >= next.length) throw Error('分类位置无效')
    next.splice(next.indexOf(newName), 1)
    next.splice(position, 0, newName)
  }
  return { ...shelf, folders: next, placement }
}

export function moveEntries(presets: Preset[], shelf: Shelf, ids: string[], target: string): Shelf {
  if (!ids.length) throw Error('请至少选择一款预设。')
  if (target !== mainFolder && !shelf.folders.includes(target)) throw Error('未找到目标分类。')
  const available = new Set(presetIds(presets))
  if (ids.some((id) => !available.has(id))) throw Error('预设列表已变化，请重新选择。')
  const placement = { ...shelf.placement }
  for (const id of ids) {
    if (target === mainFolder) delete placement[id]
    else placement[id] = target
  }
  return { ...shelf, placement }
}

export function placeImports(entries: Entry[], folder?: string): Entry[] {
  // ISPACK keeps its original grouping, even for entries from 未分类.
  // Individual XMP/ISLOOK files have no source category.
  return folder ? entries.map((row) => ({ ...row, folder: row.folder ?? folder })) : entries
}

export function editEntry(
  presets: Preset[],
  shelf: Shelf,
  index: number,
  next?: { name: string; folder: string; keywords?: string[] },
) {
  const entries = presetIds(presets)
  if (!entries[index]) throw Error('找不到此预设')
  if (next) {
    if (!validLabel(next.name)) throw Error('请填写 1–20 字的名称，避开路径符号和链接。')
    if (next.name !== presets[index].name && uniquePresetName(next.name, presets) !== next.name)
      throw Error('预设名称已存在')
    if (next.folder !== mainFolder && !shelf.folders.includes(next.folder)) throw Error('未找到该分类')
  }
  const list = presets.slice()
  if (next) {
    const original = list[index]
    const updated = { ...original, name: next.name }
    if (next.keywords !== undefined) {
      const words = normalizeKeywords(next.keywords)
      if (
        original.keywords?.length !== words.length ||
        words.some((word, i) => original.keywords?.[i] !== word)
      )
        delete updated.hubCode
      updated.keywords = words
    }
    if (original.name !== next.name) delete updated.hubCode
    list[index] = updated
  } else list.splice(index, 1)
  const changed = presetIds(list)
  const placement: Record<string, string> = {}
  const remap = new Map<string, string>()
  changed.forEach((id, i) => {
    const prior = entries[!next && i >= index ? i + 1 : i]
    remap.set(prior, id)
    const folder = next && i === index ? next.folder : shelf.placement[prior]
    if (folder && folder !== mainFolder) placement[id] = folder
  })
  const replace = (keys: string[]) => keys.flatMap((id) => (id.startsWith('m/') ? (remap.get(id) ?? []) : id))
  return {
    presets: list,
    shelf: { ...shelf, placement, recent: replace(shelf.recent), favorites: replace(shelf.favorites) },
    id: changed[index],
  }
}

export function addEntries(presets: Preset[], shelf: Shelf, entries: Entry[]) {
  const folders = shelf.folders.slice()
  const placement = { ...shelf.placement }
  const names = new Set<string>()
  const taken = new Set<string>()
  for (const { name } of presets) {
    names.add(name)
    taken.add(name.toLowerCase())
  }
  const incoming = entries.map(({ preset, folder }) => {
    const base = preset.name.replace(/ \(([2-9]|[1-9]\d+)\)$/, '')
    const duplicate = taken.has(preset.name.toLowerCase())
    const name = reservePresetName(duplicate && base && names.has(base) ? base : preset.name, taken)
    names.add(name)
    const item = { ...preset, name }
    if (item.keywords !== undefined) item.keywords = normalizeKeywords(item.keywords)
    if (folder && folder !== mainFolder) {
      if (!validLabel(folder)) throw Error('分类名称不可用')
      const existing = folders.find((f) => f.toLowerCase() === folder.toLowerCase())
      if (!existing) {
        if (folders.length >= folderLimit) throw Error('分类数超过 64 个，请先整理本地分类')
        folders.push(folder)
      }
      placement[localId(name)] = existing ?? folder
    }
    return item
  })
  return {
    presets: [...incoming, ...presets],
    shelf: { ...shelf, folders, placement },
    incoming,
    id: incoming.length ? localId(incoming[0].name) : undefined,
  }
}
