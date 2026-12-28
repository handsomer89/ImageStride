import { locale, tr, translate } from '../../i18n/index.ts'
import { mainFolder, recommended, visibleItems, kindLabels, type Item } from '../../core/presets/library.ts'
import { presetIncludes, presetKeywords } from '../../core/presets/capture.ts'
import { keywordSeparators, normalizeKeywords } from '../../core/presets/keywords.ts'
import type { Preset } from '../../core/model.ts'

// Names, folders and tags are editable data. Only use a localized title
// for the original starter with the matching versioned hub code and name.
function starter(preset: Preset) {
  return preset.hubCode && recommended.find(
    (entry) => entry.preset.hubCode === preset.hubCode && entry.preset.name === preset.name,
  )
}
export function presetTitle(preset: Preset) {
  return starter(preset) ? tr(preset.name) : preset.name
}
export function folderTitle(folder: string, items: readonly Item[] = []) {
  const builtin = folder === mainFolder || items.some((item) => {
    const entry = item.folder === folder && starter(item.preset)
    return entry && entry.folder === folder
  })
  return builtin ? tr(folder) : folder
}

export const labelList = (labels: readonly string[]) =>
  labels.map((label) => tr(label)).join(locale() === 'zh-CN' ? '、' : ', ')
export const effectLabel = (name: string) => name.split(' + ').map((part) => tr(part)).join(' + ')
export const compoundLabel = (name: string) => name.split(' · ').map((part) => tr(part)).join(' · ')
export const aspectTitle = compoundLabel

// Filter the existing sorted view, preserving the item IDs and original
// preset references used for applying, saving, sharing and favorites.
export function matchingItems(...args: Parameters<typeof visibleItems>) {
  const [page, items, shelf, kind, query, folder] = args
  const terms = query.toLowerCase().split(keywordSeparators).filter(Boolean)
  if (!terms.length || !/[a-z]/i.test(query)) return visibleItems(...args)
  return visibleItems(page, items, shelf, kind, '', folder).filter((item) => {
    const { preset } = item
    const original = presetKeywords(preset)
    const labels = [kindLabels[item.kind], ...presetIncludes(preset), ...original.split(' ')]
    const entry = starter(preset)
    if (entry) labels.push(preset.name, entry.preset.keywords?.join(' ') ?? '')
    if (item.folder === mainFolder || (entry && item.folder === entry.folder)) labels.push(item.folder)
    const text = [item.folder, preset.name, original, ...normalizeKeywords(preset.keywords),
      ...labels, ...labels.map((label) => translate('en-US', label))].join(' ').toLowerCase()
    return terms.every((term) => text.includes(term))
  })
}
