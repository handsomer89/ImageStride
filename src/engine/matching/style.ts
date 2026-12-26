import { labels, sameFace, type Edit } from '../../core/model.ts'
import { subjects, valuesFor, type Person } from '../portrait/settings.ts'
import {
  bodyKeys,
  keyNames,
  legacyLinked,
  pairs,
  portraitKeys,
  shapeKeys,
  type Landmarks,
  type PortraitKey,
  type PortraitPatch,
} from '../portrait/types.ts'
import { repairFor, type RepairSettings } from '../portrait/repair.ts'
import type { ComplexionSettings } from '../portrait/complexion'
import { faceArea } from './alignment.ts'

export const basicKeys = ['smooth', 'even', 'brighten'] as const
export type BasicKey = (typeof basicKeys)[number]
export type Field = PortraitKey | BasicKey | 'complexion'
export type Style = {
  portrait: PortraitPatch
  basic: Partial<Record<BasicKey, number>>
  repair: RepairSettings
  tone?: ComplexionSettings
}
export const repairKeys = ['acne', 'spots', 'textureKeep'] as const
export const isBody = (key: PortraitKey): key is (typeof bodyKeys)[number] => bodyKeys.some((k) => k === key)
export const isShape = (key: PortraitKey): key is (typeof shapeKeys)[number] =>
  shapeKeys.some((k) => k === key)
export const isRepair = (key: PortraitKey) => repairKeys.some((k) => k === key)
export const isBasic = (key: Field): key is BasicKey => basicKeys.some((k) => k === key)

// Use the editor's one-to-one association; require an unambiguous, visible
// nose before transferring a body adjustment across an entire series.
export function linkedPerson(points: Landmarks, face: number, aspect: number): Person {
  const person = subjects(points, aspect).find((row) => row.face === face)
  if (person?.body === undefined) return { face }
  const row = points.faces[face]
  const pose = points.bodies[person.body]
  const nose = pose[0]
  if ((nose.visibility ?? 1) < 0.6 || nose.x < 0 || nose.x > 1 || nose.y < 0 || nose.y > 1) return { face }
  const distance = (p: typeof nose, q: typeof nose) => Math.hypot((p.x - q.x) * aspect, p.y - q.y)
  const size = distance(row[10], row[152])
  const gap = distance(nose, row[1])
  if (!size || gap > 0.5 * size) return { face }
  const ambiguous =
    points.bodies.some((b, i) => i !== person.body && distance(row[1], b[0]) < gap + 0.17 * size) ||
    points.faces.some((f, i) => i !== face && distance(f[1], nose) < gap + 0.17 * size)
  return ambiguous ? { face } : person
}

export function explicitlySet(layer: PortraitPatch | undefined, k: PortraitKey) {
  return (
    layer?.[k] !== undefined || legacyLinked.some((left) => pairs[left] === k && layer?.[left] !== undefined)
  )
}

// Export only numeric settings, never source landmarks, patches or an identity
// vector. Each target must produce its own aligned patches and skin area.
export function extractStyle(
  edit: Edit,
  points: Landmarks,
  face: number,
  aspect: number,
  includeEveryone: boolean,
): Style {
  const person = linkedPerson(points, face, aspect)
  const { portrait: prev } = edit
  const values = valuesFor(prev, person)
  const portrait: PortraitPatch = {}
  const own = prev?.people[face]
  const body = person.body === undefined ? undefined : prev?.bodies[person.body]
  const customRepair = edit.repair?.people?.[face]
  for (const k of portraitKeys) {
    if (isBody(k) && person.body === undefined) continue
    const personal = explicitlySet(isBody(k) ? body : own, k)
    const inherited = includeEveryone && (values[k] !== 0 || !!prev?.manual.includes(k))
    if (personal || inherited || (customRepair && isRepair(k))) portrait[k] = values[k]
  }
  const area = faceArea(points.faces[face], aspect)
  const skin = area && edit.individuals.find((f) => sameFace(f, area))
  const basic: Style['basic'] = {}
  for (const k of basicKeys) {
    const value = skin?.[k] ?? edit.values[k]
    if ((skin && value !== edit.values[k]) || (includeEveryone && (value || edit.manual.includes(k))))
      basic[k] = value
  }
  const source = edit.complexion?.people?.[face] ?? (includeEveryone ? edit.complexion : undefined)
  const tone =
    source && (source.strength > 0 || edit.complexion?.people?.[face])
      ? { strength: source.strength, texture: source.texture }
      : undefined
  return { portrait, basic, repair: repairFor(edit.repair, face), tone }
}

export type FieldGroup = { title: string; entries: { key: Field; name: string; value: number }[] }
const labelsForMode = { classic: '经典', neural: 'AI 祛瑕', hybrid: '混合' }

export function fieldGroups(style: Style): FieldGroup[] {
  const entries = portraitKeys.flatMap((key) => {
    const value = style.portrait[key]
    return value === undefined ? [] : [{ key, name: keyNames[key] + (pairs[key] ? ' · 左' : ''), value }]
  })
  const basic = basicKeys.flatMap((key) => {
    const value = style.basic[key]
    return value === undefined ? [] : [{ key, name: labels[key], value }]
  })
  const tone: FieldGroup[] = style.tone
    ? [
        {
          title: 'AI 匀肤',
          entries: [
            { key: 'complexion', name: '匀肤 · 肌理 ' + style.tone.texture, value: style.tone.strength },
          ],
        },
      ]
    : []
  return [
    {
      title: '祛除瑕疵 · ' + labelsForMode[style.repair.mode],
      entries: entries.filter((e) => isRepair(e.key)),
    },
    {
      title: '皮肤与眼牙',
      entries: [...basic, ...entries.filter((e) => !isRepair(e.key) && !isShape(e.key) && !isBody(e.key))],
    },
    ...tone,
    { title: '面部重塑', entries: entries.filter((e) => isShape(e.key)) },
    { title: '全身美型', entries: entries.filter((e) => isBody(e.key)) },
  ].filter((group) => group.entries.length)
}
