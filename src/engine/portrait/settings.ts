import {
  bodyKeys,
  type Body,
  pairs,
  legacyLinked,
  portraitKeys,
  portraitDefaults,
  type Point,
  type PortraitEdit,
  type PortraitPatch,
  type PortraitKey,
  type Landmarks,
} from './types.ts'

export type Person = { face?: number; body?: number }
export function subjects(points: Landmarks, aspect: number): Person[] {
  // Unique nearest nose matches only. An unmatched pose still has its own selector.
  const list: Person[] = points.faces.map((_, face) => ({ face }))
  const distance = (a: Point, b: Point) => Math.hypot((a.x - b.x) * aspect, a.y - b.y)
  const matches = points.faces
    .flatMap((f, face) =>
      points.bodies.map((b, body) => ({
        face,
        body,
        dist: distance(f[1], b[0]) / Math.max(0.001, distance(f[10], f[152])),
      })),
    )
    .sort((a, b) => a.dist - b.dist)
  const used = new Set<number>()
  for (const { face, body, dist } of matches) {
    if (dist > 0.65 || used.has(body) || list[face].body !== undefined) continue
    list[face].body = body
    used.add(body)
  }
  points.bodies.forEach((_, body) => {
    if (!used.has(body)) list.push({ body })
  })
  return list
}

// In 0.3 these four controls affected both sides with just one stored value.
// Expand each layer *before* combining layers: an old individual setting must
// override both sides even after the group has independent right-side values.
function expandLinked(values?: PortraitPatch) {
  const expanded = { ...values }
  for (const key of legacyLinked) {
    const right = pairs[key]!
    if (values?.[key] !== undefined && values[right] === undefined) expanded[right] = values[key]
  }
  return expanded
}

export function valuesFor(edit?: PortraitEdit, person?: Person) {
  return {
    ...portraitDefaults,
    ...expandLinked(edit?.values),
    ...(person?.face !== undefined && expandLinked(edit?.people[person.face])),
    ...(person?.body !== undefined && expandLinked(edit?.bodies[person.body])),
  }
}

export function hasPortrait(p: PortraitEdit) {
  return [p.values, ...Object.values(p.people), ...Object.values(p.bodies)].some((v) =>
    portraitKeys.some((k) => k !== 'textureKeep' && v[k]),
  )
}
export function changePortrait(
  prev: PortraitEdit | undefined,
  landmarks: Landmarks,
  patch: PortraitPatch,
  person?: Person,
  mode: 'manual' | 'sync' | 'protect' | 'reset' = 'manual',
): PortraitEdit | undefined {
  const next: PortraitEdit = {
    landmarks,
    values: expandLinked(prev?.values),
    people: { ...prev?.people },
    bodies: { ...prev?.bodies },
    manual: [...(prev?.manual ?? [])],
  }
  for (const key of legacyLinked) {
    const right = pairs[key]!
    if (prev?.manual.includes(key) && prev.values[right] === undefined && !next.manual.includes(right)) {
      next.manual.push(right)
      next.values[right] ??= 0
    }
  }
  for (const k of portraitKeys) {
    const value = patch[k]
    if (value === undefined) continue
    const body = bodyKeys.includes(k as keyof Body)
    if (person) {
      const i = body ? person.body : person.face
      if (i === undefined) continue
      const entries = body ? next.bodies : next.people
      const overrides = expandLinked(entries[i])
      if (
        mode !== 'reset' &&
        pairs[k] &&
        overrides[pairs[k]!] === undefined &&
        legacyLinked.some((name) => name === k) &&
        patch[pairs[k]!] === undefined
      )
        overrides[pairs[k]!] = next.values[pairs[k]!] ?? 0
      if (mode === 'reset') delete overrides[k]
      else overrides[k] = value
      if (Object.keys(overrides).length) entries[i] = overrides
      else delete entries[i]
    } else {
      if (!(body ? landmarks.bodies : landmarks.faces).length) continue
      if (mode === 'protect' && next.manual.includes(k)) continue
      if (mode !== 'reset' && pairs[k] && legacyLinked.some((name) => name === k))
        next.values[pairs[k]!] ??= 0
      next.manual = next.manual.filter((m) => m !== k)
      if (mode === 'manual') next.manual.push(k)
      if (value || (mode !== 'reset' && (pairs[k] || Object.values(pairs).includes(k))))
        next.values[k] = value
      else delete next.values[k]
    }
  }
  return !next.manual.length &&
    !Object.keys(next.values).length &&
    !Object.keys(next.people).length &&
    !Object.keys(next.bodies).length
    ? undefined
    : next
}

export function selectPortrait(values: PortraitPatch, fields: PortraitKey[], percent = 100) {
  const patch: PortraitPatch = {}
  for (const k of fields) patch[k] = Math.round(((values[k] ?? 0) * percent) / 100)
  for (const key of legacyLinked) {
    const right = pairs[key]!
    if (patch[key] !== undefined && values[right] === undefined && patch[right] === undefined)
      patch[right] = patch[key]
  }
  return patch
}
export function transformPortrait(edit: PortraitEdit, transform: (p: Point) => Point) {
  const convert = (list: Point[][]) => list.map((row) => row.map((p) => ({ ...p, ...transform(p) })))
  return {
    ...edit,
    landmarks: { faces: convert(edit.landmarks.faces), bodies: convert(edit.landmarks.bodies) },
  }
}
