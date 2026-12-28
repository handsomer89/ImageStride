import { tr } from '../../i18n/index.ts'
import { sameFace, type Edit } from '../../core/model.ts'
import { capturePreset, captureOmissions } from '../../core/presets/capture.ts'
import { faceArea } from '../../engine/matching/alignment.ts'
import { portraitScope } from '../../engine/portrait/scope.ts'
import { subjects, type Person } from '../../engine/portrait/settings.ts'
import type { Face } from '../../engine/faces'

export type RecipeSource = {
  label: string
  person?: Person
  area?: Face
  individual?: number
}

// Choices refer only to the current edit. Their indexes and crop rectangles are
// never copied into the saved preset, share code or another photo.
export function recipeSources(edit: Edit, aspect: number) {
  const points = edit.portrait?.landmarks
  const choices: RecipeSource[] = []
  const matched = new Set<number>()
  if (points) {
    const people = subjects(points, aspect)
    people.forEach((person, index) => {
      const face = person.face !== undefined ? faceArea(points.faces[person.face], aspect) : undefined
      const scope = portraitScope(edit, person, face)
      if (!scope.adjusted) return
      if (scope.skinIndex >= 0) matched.add(scope.skinIndex)
      const body = person.body !== undefined ? points.bodies[person.body] : undefined
      const area =
        face ??
        (body?.[0] && body[11] && body[12]
          ? {
              x: body[0].x,
              y: body[0].y,
              size: Math.max(0.06, Math.hypot(body[11].x - body[12].x, (body[11].y - body[12].y) / aspect)),
            }
          : undefined)
      choices.push({ label: tr(face ? '人物 {0}' : '身形 {0}', index + 1), person, area })
    })
  }
  // A classic skin-only edit may predate saved landmark data. Reuse those
  // three numbers, not the original crop or any other person's settings.
  edit.individuals.forEach((area, individual) => {
    if (matched.has(individual)) return
    choices.push({ label: tr('肤色 {0}', individual + 1), individual, area })
  })
  return choices
}

export function defaultSource(choices: RecipeSource[], selected?: Person) {
  if (!selected) return -1
  return choices.findIndex(({ person }) =>
    selected.face !== undefined
      ? person?.face === selected.face
      : selected.body !== undefined && person?.body === selected.body,
  )
}

export function captureSource(edit: Edit, aspect: number, source?: RecipeSource) {
  const options = { aspect, person: source?.person?.face, body: source?.person?.body }
  const individual = source?.individual === undefined ? undefined : edit.individuals[source.individual]
  if (individual && source?.area && sameFace(individual, source.area)) {
    const { smooth, even, brighten } = individual
    const merged = {
      ...edit,
      values: { ...edit.values, smooth, even, brighten },
      individuals: edit.individuals.filter((_, index) => index !== source.individual),
    }
    const preset = capturePreset(merged, '', options)
    // A personal zero cancels an inherited nonzero adjustment when reused.
    for (const key of ['smooth', 'even', 'brighten'] as const) {
      if (individual[key] !== edit.values[key]) preset.values[key] = individual[key]
    }
    return { preset, omissions: captureOmissions(merged, options) }
  }
  return { preset: capturePreset(edit, '', options), omissions: captureOmissions(edit, options) }
}
