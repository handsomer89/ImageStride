import { translate } from '../../i18n/index.ts'
import { details, type Example } from './templateInfo.ts'
import type { SavedWorkflow } from './workflowLibrary.ts'
import { modes, regionActions, regionTaskOf, regions } from '../../engine/generation/workflow.ts'

export const tabs = ['所有', '收藏', '最近'] as const
export type Tab = (typeof tabs)[number]
export type Entry = SavedWorkflow & {
  key: string
  example?: Example
  description: string
  hint: string
  search: string
}

const normalize = (value: string) => value.normalize('NFKC').toLowerCase()
export function catalog(items: SavedWorkflow[]): Entry[] {
  return items.map((item) => {
    const { mode, name, region, prompt } = item.workflow
    const info = item.starter ? details[item.starter] : undefined
    const description = info?.description ?? ''
    const hint = mode === 'fill' ? regionActions[regionTaskOf(item.workflow)] : modes[mode]
    // Index built-in labels in both languages. Keep imported names, prompts
    // and codes literal, even when they happen to match a built-in string.
    const labels: string[] = [hint, modes[mode], regions[region]]
    if (info) labels.push(name, prompt, info.keywords, description)
    const search = normalize(
      [name, prompt, item.code, ...labels, ...labels.map((text) => translate('en-US', text))].join(' '),
    )
    return { ...item, key: name, description, example: info?.example, hint, search }
  })
}

export type Preferences = { favorites: string[]; recent: string[] }
const recentLimit = 12
export function preferences(value: unknown, entries: Entry[]): Preferences {
  const saved = value as Partial<Preferences> | null
  const known = new Set(entries.map((row) => row.key))
  function restore(ids: unknown) {
    if (!Array.isArray(ids)) return []
    const keys = ids.filter((id): id is string => typeof id === 'string' && known.has(id))
    return [...new Set(keys)]
  }
  return { favorites: restore(saved?.favorites), recent: restore(saved?.recent).slice(0, recentLimit) }
}
export function remember(prefs: Preferences, key: string, favorite = false): Preferences {
  if (!favorite)
    return { ...prefs, recent: [key, ...prefs.recent.filter((k) => k !== key)].slice(0, recentLimit) }
  const { favorites } = prefs
  return {
    ...prefs,
    favorites: favorites.includes(key) ? favorites.filter((k) => k !== key) : [key, ...favorites],
  }
}

export function removeEntry(items: SavedWorkflow[], prefs: Preferences, entry: Entry) {
  // Delete only the exact recipe shown in the confirmation. A stale selection
  // must not remove a replacement saved with the same name.
  const index = items.findIndex((item) => item.workflow === entry.workflow)
  if (index < 0) throw Error('这个工作流已不存在。')
  const keep = (key: string) => key !== entry.key
  return {
    items: items.filter((_, i) => i !== index),
    prefs: { favorites: prefs.favorites.filter(keep), recent: prefs.recent.filter(keep) },
  }
}

export function filterEntries(entries: Entry[], prefs: Preferences, tab: Tab, query: string) {
  const words = normalize(query.trim()).split(/\s+/).filter(Boolean)
  const keys = tab === '收藏' ? prefs.favorites : tab === '最近' ? prefs.recent : null
  const rows = keys ? keys.flatMap((key) => entries.filter((row) => row.key === key)) : entries
  return rows.filter((row) => words.every((word) => row.search.includes(word)))
}
