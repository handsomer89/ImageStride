import { sameFace, type Edit } from '../../core/model.ts'
import type { Face } from '../faces.ts'
import { clearRepair } from './repair.ts'
import type { Person } from './settings.ts'
import { resetTone } from './toneMode.ts'
import { legacyLinked, pairs, type PortraitKey } from './types.ts'

export const skincare = ['smooth', 'even', 'brighten'] as const

// Only committed values drive visibility. Dropping a draft slider at zero must
// never unmount the range input before pointer capture commits the edit.
export function portraitScope(edit: Edit, person?: Person, area?: Face | null) {
  const { portrait: p, repair, complexion } = edit
  const face = person?.face
  const body = person?.body
  const patch = person
    ? { ...(face !== undefined && p?.people[face]), ...(body !== undefined && p?.bodies[body]) }
    : (p?.values ?? {})
  // An explicit personal zero suppresses a common value and is an adjustment.
  const fields = new Set((Object.keys(patch) as PortraitKey[]).filter((k) => person || patch[k]))
  for (const key of legacyLinked) {
    const right = pairs[key]!
    if (fields.has(key) && patch[right] === undefined) fields.add(right)
  }
  const skinIndex = area && face !== undefined ? edit.individuals.findIndex((v) => sameFace(v, area)) : -1
  const skin = edit.individuals[skinIndex]
  const basic = new Set(
    skincare.filter((k) => (person ? skin && (skin[k] || skin[k] !== edit.values[k]) : edit.values[k])),
  )
  // A stored trio of identical zeroes still pins this person to zero when the
  // shared sliders move later. Keep the override accessible for removal.
  if (skin && !basic.size) for (const key of skincare) basic.add(key)
  const blemish = person
    ? face !== undefined && !!repair?.people?.[face]
    : !!(repair && (repair.manual || repair.mode !== 'classic'))
  const tone = person
    ? face !== undefined && !!complexion?.people?.[face]
    : !!(complexion?.manual || complexion?.strength)
  const adjusted = !!(fields.size || basic.size || blemish || tone)
  return { fields, basic, skinIndex, blemish, tone, adjusted }
}

export function resetPortraitSubject(edit: Edit, person: Person, area?: Face | null): Edit {
  const scope = portraitScope(edit, person, area)
  if (!scope.adjusted) return edit
  const { face, body } = person
  const next = { ...edit, face: null }
  // Never run a global reset for an unmatched pose. In particular, avoid
  // expanding legacy paired controls, changing neighbours or replacing points.
  if (edit.portrait && scope.fields.size) {
    const p = { ...edit.portrait }
    if (face !== undefined && p.people[face]) {
      p.people = { ...p.people }
      delete p.people[face]
    }
    if (body !== undefined && p.bodies[body]) {
      p.bodies = { ...p.bodies }
      delete p.bodies[body]
    }
    next.portrait = p
  }
  if (face !== undefined) {
    if (scope.skinIndex >= 0) next.individuals = edit.individuals.filter((_, i) => i !== scope.skinIndex)
    if (scope.blemish) next.repair = clearRepair(edit.repair, face)
    if (scope.tone && edit.complexion) next.complexion = resetTone(edit.complexion, face)
  }
  return next
}
