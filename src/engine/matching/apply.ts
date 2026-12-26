import { adjust, isManual, sameFace, sizeOf, type Photo, type Edit } from '../../core/model.ts'
import { sameEdit } from '../../core/equality.ts'
import { changePortrait, valuesFor } from '../portrait/settings.ts'
import { supportedBody, supportedFace } from '../portrait/shape.ts'
import { setRepair, repairFor, type RepairPatch } from '../portrait/repair.ts'
import { complexionDefaults, updateComplexion } from '../portrait/complexion.ts'
import { keepLandmarks } from '../portrait/subjects.ts'
import type { Landmarks, PortraitPatch } from '../portrait/types'
import { faceArea } from './alignment.ts'
import { explicitlySet, isBasic, isBody, isShape, linkedPerson, type Field, type Style } from './style.ts'

export type PatchBuilder = (kind: 'repair' | 'tone', face: number) => Promise<RepairPatch | undefined>
export type Transfer = { edit?: Edit; issues: Set<string> }

export async function transfer(
  target: Photo,
  points: Landmarks,
  face: number,
  style: Style,
  fields: ReadonlySet<Field>,
  protect: boolean,
  build: PatchBuilder,
  signal: AbortSignal,
): Promise<Transfer> {
  signal.throwIfAborted()
  if (!points.faces[face]) throw Error('人物定位已改变')
  const base = target.edit
  const { width, height } = sizeOf(target, false)
  const aspect = width / height
  const area = faceArea(points.faces[face], aspect)
  if (!area) throw Error('人物定位不完整')
  const person = linkedPerson(points, face, aspect)
  const prev = base.portrait
  const own = prev?.people[face]
  const issues = new Set<string>()
  const patch: PortraitPatch = {},
    basic: Style['basic'] = {}
  const editedSkin = base.individuals.some((f) => sameFace(f, area))
  const edit = { ...base }
  let changed = false
  for (const key of fields) {
    if (isBasic(key)) {
      if (style.basic[key] === undefined) continue
      if (protect && (editedSkin || base.manual.includes(key))) issues.add('已保留手调')
      else basic[key] = style.basic[key]
      continue
    }
    if (key === 'complexion' || style.portrait[key] === undefined) continue
    const local = isBody(key) ? (person.body === undefined ? undefined : prev?.bodies[person.body]) : own
    if (protect && (explicitlySet(local, key) || prev?.manual.includes(key))) {
      issues.add('已保留手调')
      continue
    }
    if (
      isBody(key) &&
      (person.body === undefined || !supportedBody(points.bodies[person.body], width, height, key))
    ) {
      issues.add('姿态不可用')
      continue
    }
    if (isShape(key) && !supportedFace(points.faces[face], width, height, key)) {
      issues.add('五官定位不完整')
      continue
    }
    patch[key] = style.portrait[key]
  }

  if (Object.keys(basic).length) {
    // A spatial skin adjustment must not overlap an existing person's center.
    const collision = points.faces.some((f, i) => {
      const other = faceArea(f, aspect)
      return face !== i && !!other && sameFace(other, area)
    })
    if (collision) issues.add('肤色区域重叠')
    else {
      edit.individuals = adjust({ ...base, face: area }, basic).individuals
      changed = true
    }
  }

  if (patch.acne !== undefined || patch.spots !== undefined) {
    const keepMode =
      protect &&
      (base.repair?.manual ||
        base.repair?.people?.[face] ||
        own?.acne !== undefined ||
        own?.spots !== undefined ||
        prev?.manual.some((k) => k === 'acne' || k === 'spots'))
    const mode = keepMode ? repairFor(base.repair, face) : style.repair
    const current = valuesFor(prev, person)
    const active = (patch.acne ?? current.acne) || (patch.spots ?? current.spots)
    const needsPatch = active && mode.mode !== 'classic' && !base.repair?.patches.some((p) => p.face === face)
    try {
      const updated = setRepair(base.repair, face, mode)
      if (needsPatch) {
        const generated = await build('repair', face)
        signal.throwIfAborted()
        if (generated?.face !== face) throw Error('缺少当前人脸修补图')
        updated.patches = [...updated.patches, generated]
      }
      if (base.repair || mode.mode !== 'classic') edit.repair = updated
      if (keepMode && !sameEdit(mode, style.repair)) issues.add('已保留祛瑕方式')
    } catch {
      signal.throwIfAborted()
      delete patch.acne
      delete patch.spots
      delete patch.textureKeep
      issues.add('祛瑕未完成')
    }
  }

  if (fields.has('complexion') && style.tone) {
    const tone = base.complexion
    if (protect && (tone?.people?.[face] || isManual(base, 'complexion'))) issues.add('已保留手调')
    else if (style.tone.strength || tone) {
      try {
        const source = tone ?? { strength: 0, texture: complexionDefaults.texture, patches: [] }
        const updated = updateComplexion(source, style.tone, face)
        if (style.tone.strength && !source.patches.some((p) => p.face === face)) {
          const generated = await build('tone', face)
          signal.throwIfAborted()
          if (generated?.face !== face) throw Error('缺少当前人脸匀肤图')
          updated.patches = [...source.patches, generated]
        }
        edit.complexion = updated
        changed = true
      } catch {
        signal.throwIfAborted()
        issues.add('匀肤未完成')
      }
    }
  }
  if (Object.keys(patch).length) {
    edit.portrait = changePortrait(prev, points, patch, person)
    changed = true
  } else if (changed) edit.portrait = keepLandmarks(edit, points)

  signal.throwIfAborted()
  return { edit: changed && !sameEdit(edit, base) ? edit : undefined, issues }
}
