import { tr } from '../../i18n/index.ts'
import { effectLabel } from './display.ts'
import { labels, type Preset } from '../../core/model.ts'
import { selectPortrait } from '../../engine/portrait/settings.ts'
import { pairs, portraitKeys, type PortraitEdit } from '../../engine/portrait/types.ts'
import {
  hasRegion,
  localRetouchKeys,
  localRetouchLabels,
  regionConfig,
  targetName,
  type RegionLayer,
  type RegionSettings,
} from '../../engine/masks/semantic.ts'

// A legacy slider can stand for two values. Expand it before displaying the
// checkboxes so that unchecking its right side is respected by selectPortrait.
export function portraitChoices(portrait?: PortraitEdit, captured?: Preset) {
  const defined = portraitKeys.filter(
    (k) => portrait?.values[k] !== undefined || portrait?.manual.includes(k),
  )
  const values = captured?.portrait ?? selectPortrait(portrait?.values ?? {}, defined)
  const available = portraitKeys.filter((k) => values[k] !== undefined || portrait?.manual.includes(k))
  const active = new Set(
    available.filter((k) => (captured ? captured.portrait?.[k] !== undefined : !!values[k])),
  )
  if (!captured) {
    for (const left of portraitKeys) {
      const right = pairs[left]
      if (!right || (!active.has(left) && !active.has(right))) continue
      if (available.includes(left)) active.add(left)
      if (available.includes(right)) active.add(right)
    }
  }
  return { values, available, active: available.filter((k) => active.has(k)) }
}

function layerDescription(layer: RegionSettings) {
  const description: string[] = []
  for (const k of ['exposure', 'temp', 'tint', 'contrast', 'saturation'] as const)
    if (layer[k]) description.push(tr(labels[k]) + ' ' + (layer[k] > 0 ? '+' : '') + layer[k])
  for (const k of localRetouchKeys) if (layer[k]) description.push(tr(localRetouchLabels[k]) + ' ' + layer[k])
  if (layer.feather) description.push(tr('羽化') + ' ' + layer.feather)
  if (layer.opacity !== 100) description.push(tr('不透明度') + ' ' + layer.opacity + '%')
  if (!layer.enabled) description.unshift(tr('已关闭'))
  return description.join(' · ') || tr('无调整')
}

// Keep the source panel's original numbers even when an inactive layer is
// omitted or two adjacent layers address the same region.
export function regionChoices(layers: readonly RegionLayer[] = [], activeOnly = false) {
  return layers.flatMap((layer, index) => {
    if (activeOnly && !hasRegion(layer)) return []
    const settings = regionConfig(layer)
    const target = effectLabel(targetName(layer.bits)) + (layer.invert ? tr(' · 反选') : '')
    return [{ index, target, settings, summary: layerDescription(settings) }]
  })
}
export type RegionChoice = ReturnType<typeof regionChoices>[number]

export function selectRegions(choices: RegionChoice[], selected: readonly number[]) {
  const layers = choices.filter((choice) => selected.includes(choice.index)).map((choice) => choice.settings)
  return layers.length ? layers : undefined
}

// This flag belongs only to the one-shot editor command. The selected
// preset itself is used unchanged by "Save a copy" and all share formats.
export type LookApplication = Preset & { append?: true }
export function forDetailApply(selected: Preset, sourceLayers: number): LookApplication {
  const count = selected.semantic?.length ?? 0
  return count > 0 && count < sourceLayers ? { ...selected, append: true } : selected
}
