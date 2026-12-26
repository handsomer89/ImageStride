import { activeValues, adjust, type Edit } from '../../core/model.ts'
import { faceArea } from '../matching/alignment.ts'
import {
  clearComplexion,
  complexionDefaults,
  updateComplexion,
  type ComplexionEdit,
  type ComplexionSettings,
} from './complexion.ts'
import { repairFor, type RepairMode } from './repair.ts'

// A preference is stored beside its own layer, never inside a preset or a
// transferred recipe. The renderer and older clients only need the effective
// strength (zero for classic). A hand-adjusted zero is different from pause.
type StoredTone = ComplexionSettings & { pausedStrength?: number }
export type ToneMode = 'classic' | 'neural'
type Scope = number | null

type Layer = { manual?: boolean; people?: Record<number, object> }
function isExplicit(layer: Layer | undefined, who: Scope) {
  const own = who === null ? undefined : layer?.people?.[who]
  return own ? !('automatic' in own && own.automatic === true) : !!layer?.manual
}

// A click on Natural follows the model center again next time. Only an
// explicit mode or slider adjustment pins the choice for its current scope.
function autoLayer<T extends Layer>(before: T | undefined, next: T | undefined, who: Scope): T | undefined {
  if (!next || next === before || isExplicit(before, who)) return next
  if (who === null) return { ...next, manual: false }
  const own = next.people?.[who]
  if (!own) return next
  return { ...next, people: { ...next.people, [who]: { ...own, automatic: true } } }
}
export function naturalResult(before: Edit, next: Edit, who: Scope): Edit {
  return {
    ...next,
    repair: autoLayer(before.repair, next.repair, who),
    complexion: autoLayer(before.complexion, next.complexion, who),
  }
}

export function toneFor(layer: ComplexionEdit | undefined, who: Scope) {
  const own = who === null ? undefined : layer?.people?.[who]
  const selected: StoredTone | undefined = own ?? layer
  const explicit = isExplicit(layer, who)
  const computed = !!layer?.patches.some((p) => who === null || p.face === who)
  const paused = selected?.strength === 0 && explicit ? selected.pausedStrength : undefined
  const neural = !!selected && (selected.strength > 0 || (computed && explicit && paused === undefined))
  const settings =
    selected && (neural || paused !== undefined)
      ? { strength: paused ?? selected.strength, texture: selected.texture }
      : { ...complexionDefaults }
  return { neural, explicit, settings, computed }
}

export function switchTone(
  layer: ComplexionEdit | undefined,
  who: Scope,
  mode: ToneMode,
  settings = toneFor(layer, who).settings,
): ComplexionEdit {
  const start = layer ?? { strength: 0, texture: complexionDefaults.texture, patches: [] }
  const next: StoredTone = {
    strength: mode === 'classic' ? 0 : settings.strength,
    texture: settings.texture,
    pausedStrength: mode === 'classic' ? settings.strength : undefined,
  }
  return updateComplexion(start, next, who)
}

export function resetTone(layer: ComplexionEdit, who: Scope) {
  const result = clearComplexion(layer, who)
  if (result && who === null) delete (result as StoredTone).pausedStrength
  return result
}

export function hasActiveTone(edit: Edit, who: Scope = null) {
  const layer = edit.complexion
  return !!layer?.patches.some(
    (p) => (who === null || p.face === who) && p.count > 0 && (layer.people?.[p.face] ?? layer).strength > 0,
  )
}

// Keep the user's classic adjustments where available. Otherwise compare
// against traditional equalization at the same numeric strength, confined
// to the faces carrying an active AI patch. This edit is preview-only.
export function classicToneEdit(edit: Edit, aspect: number): Edit {
  const layer = edit.complexion
  if (!layer) return edit
  const result: Edit = { ...edit, complexion: undefined }
  for (const patch of layer.patches) {
    const { strength } = layer.people?.[patch.face] ?? layer
    const row = edit.portrait?.landmarks.faces[patch.face]
    if (!row || !strength || !patch.count) continue
    const face = faceArea(row, aspect)
    if (!face) continue
    const source = { ...result, face }
    const { smooth, even } = activeValues(source)
    if (!smooth && !even) result.individuals = adjust(source, { even: strength }).individuals
  }
  return result
}

type Defaults = { repair: string; tone: string; canRepair: boolean; canTone: boolean }
export function naturalMethods(edit: Edit, who: Scope, defaults: Defaults) {
  const tone = toneFor(edit.complexion, who)
  const current = repairFor(edit.repair, who)
  const explicitRepair = isExplicit(edit.repair, who)
  const requested = explicitRepair ? current.mode : defaults.repair
  const ready = edit.repair?.patches.some((p) => who === null || p.face === who)
  const mode: RepairMode =
    (requested === 'neural' || requested === 'hybrid') && (defaults.canRepair || ready)
      ? requested
      : 'classic'
  const useTone = tone.explicit ? tone.neural : defaults.tone === 'neural'
  return { mode, neural: useTone && (defaults.canTone || tone.computed) }
}
