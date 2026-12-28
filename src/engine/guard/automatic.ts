import type { Edit } from '../../core/model.ts'
import { garmentMask } from '../garment/settings.ts'
import type { MatteQuality } from '../masks/background.ts'
import { unpack, type Raster } from '../masks/raster.ts'
import { valuesFor } from '../portrait/settings.ts'
import { bodyKeys, shapeKeys } from '../portrait/types.ts'
import { guardDefaults, type GuardEdit } from './mask.ts'

/** No field at all means that protection is armed. A stored choice always wins. */
export function guardPaused(edit: Edit) {
  return edit.guard ? !edit.guard.enabled || !edit.guard.strength : !!edit.guardPaused
}

// Only a change to an effective geometry control starts segmentation. In
// particular, touching skin on an old reshaped image must not change its edges.
export function changesShape(next: Edit, prev?: Edit) {
  const from = prev?.warps.length ?? 0
  for (let i = from; i < next.warps.length; i++) {
    const { r, dx, dy } = next.warps[i]
    if (r > 0 && (dx || dy)) return true
  }
  const portrait = next.portrait
  if (!portrait || portrait === prev?.portrait) return false
  return (
    portrait.landmarks.faces.some((_, face) => {
      const after = valuesFor(portrait, { face })
      const before = valuesFor(prev?.portrait, { face })
      return shapeKeys.some((k) => after[k] && before[k] !== after[k])
    }) ||
    portrait.landmarks.bodies.some((_, body) => {
      const after = valuesFor(portrait, { body })
      const before = valuesFor(prev?.portrait, { body })
      return bodyKeys.some((k) => after[k] && before[k] !== after[k])
    })
  )
}

export type GuardSource = { quality: MatteQuality; matte?: Raster; map?: Raster }
export function guardMethod(preferred: MatteQuality, precise: boolean, quick: boolean) {
  if (preferred !== 'semantic' && !precise && quick) return 'semantic'
  if (preferred === 'semantic' && !quick && precise) return 'matte'
  return preferred
}

export function guardSource(
  edit: Edit,
  preferred: MatteQuality,
  precise: boolean,
  quick: boolean,
): GuardSource | undefined {
  const map = edit.semantic?.map ?? garmentMask(edit.garment)
  const quality = guardMethod(preferred, precise, !!map || quick)
  if (edit.background) return { quality: edit.background.quality, matte: edit.background.matte }
  // Lighting and lens masks don't store the segmentation model. Preserve the
  // mask itself and record the method to use if this recipe is replayed.
  const existing = edit.lighting?.matte ?? edit.lens?.matte
  if (existing) return { quality, matte: existing }
  if (quality !== 'semantic' && precise) return { quality }
  if (map || quick) return { quality, map }
}

// Interactive protection only. A recipe or an existing hand-painted guard
// must never change method just because a local inference job timed out.
export async function prepareGuard(
  source: GuardSource,
  { edit, automatic, segment }: { edit: Edit; automatic: boolean; segment: boolean },
  separate: (quality: MatteQuality, map?: Raster) => Promise<Raster>,
) {
  const { quality, matte } = source
  if (matte) {
    const data = unpack(matte)
    if (matte.planes !== 1 || !data.some(x => x >= 120) || !data.some(x => x <= 95))
      throw Error('现有选区无法区分人物与背景')
    return { quality, matte }
  }
  try {
    return { quality, matte: await separate(quality, source.map) }
  } catch (error) {
    if (!automatic || edit.guard || edit.guardPaused || quality === 'semantic' ||
      (error instanceof Error && (error.name === 'AbortError' || error.message === '已取消'))) throw error
    const map = edit.semantic?.map ?? garmentMask(edit.garment)
    if (!map && !segment) throw error
    return { quality: 'semantic' as const, matte: await separate('semantic', map) }
  }
}

// A recipe names a specific method. Keep that method if possible, then
// consider other masks on the target, then an installed alternative.
export function recipeGuardSource(
  edit: Edit,
  preferred: MatteQuality,
  precise: boolean,
  quick: boolean,
): GuardSource | undefined {
  const guard = edit.guard
  if (guard?.quality === preferred) return { quality: preferred, matte: guard.matte }
  if (edit.background?.quality === preferred) return { quality: preferred, matte: edit.background.matte }
  if (preferred !== 'semantic' ? precise : quick || edit.semantic || garmentMask(edit.garment))
    return { quality: preferred }
  if (guard) return { quality: guard.quality, matte: guard.matte }
  return guardSource(edit, preferred, precise, quick)
}

export function withGuard(edit: Edit, quality: MatteQuality, matte: Raster, automatic = false): Edit {
  const { guardPaused: _paused, ...rest } = edit
  const guard: GuardEdit = { ...(edit.guard ?? guardDefaults), enabled: true, quality, matte }
  if (automatic) guard.automatic = true
  else delete guard.automatic
  return { ...rest, guard }
}

export function toggleGuard(edit: Edit, enabled: boolean): Edit {
  const { guardPaused: _paused, ...rest } = edit
  if (edit.guard) {
    const { automatic: _automatic, ...guard } = edit.guard
    return { ...rest, guard: { ...guard, enabled } }
  }
  return enabled ? rest : { ...rest, guardPaused: true }
}
