import type { Edit } from '../../core/model'
import type { Landmarks, Point, PortraitEdit } from './types'
import type { Person } from './settings'
import type { RepairPatch } from './repair'

// A body without a matched face can move to another position when a newly
// detected face is added. Track the stable feature index instead of a row.
export function subjectIndex(people: Person[], selected?: Person) {
  if (!selected) return -1
  return people.findIndex((p) =>
    selected.face !== undefined ? p.face === selected.face : p.body === selected.body,
  )
}

// Local landmark proximity on the same, unrotated canvas only. A new model
// may add or reorder detections. Never transfer a selection by row number.
export function nearestLandmark(
  row: Point[],
  candidates: Point[][],
  feature: keyof Landmarks,
  aspect: number,
) {
  const [nose, top, bottom] = feature === 'faces' ? [1, 10, 152] : [0, 11, 12]
  const distance = (a: Point, b: Point) => Math.hypot((a.x - b.x) * aspect, a.y - b.y)
  const span = distance(row[top], row[bottom])
  const [best, next] = candidates
    .map((points, index) => ({ index, gap: distance(points[nose], row[nose]) }))
    .sort((a, b) => a.gap - b.gap)
  if (!best || best.gap > Math.max(0.015, span * 0.55) || (next && next.gap <= best.gap * 1.5)) return -1
  return best.index
}

export type SubjectSelection = { person: Person; points: Landmarks }
export function selectedIndex(
  people: Person[],
  selected: SubjectSelection | undefined,
  points: Landmarks,
  aspect: number,
) {
  if (!selected) return -1
  const { person, points: previous } = selected
  const face = person.face !== undefined
  const feature = face ? 'faces' : 'bodies'
  const from = person.face ?? person.body
  if (from === undefined || !previous[feature][from]) return -1
  if (previous[feature] === points[feature]) return subjectIndex(people, person)
  const index = nearestLandmark(previous[feature][from], points[feature], feature, aspect)
  // If the original face disappeared its neighbour might now be the closest.
  if (index < 0 || nearestLandmark(points[feature][index], previous[feature], feature, aspect) !== from)
    return -1
  return subjectIndex(people, face ? { face: index } : { body: index })
}

// The protection checkbox can be changed before the first repair. Its
// temporary choice follows the same face, even if detection order changes.
export function pendingProtection(
  values: Record<string, boolean>,
  before: Landmarks | undefined,
  after: Landmarks | undefined,
  aspect: number,
) {
  if (!before || !after || before.faces === after.faces || !Object.keys(values).length) return values
  const next: Record<string, boolean> = {}
  const faces = after.faces.map((_, face) => ({ face }))
  for (const [scope, protect] of Object.entries(values)) {
    if (scope === 'null') next[scope] = protect
    else {
      const selected = { person: { face: Number(scope) }, points: before }
      const index = selectedIndex(faces, selected, after, aspect)
      if (index >= 0) next[index] = protect
    }
  }
  return next
}

export function keepLandmarks(edit: Edit, landmarks: Landmarks): PortraitEdit {
  return edit.portrait
    ? { ...edit.portrait, landmarks }
    : { landmarks, values: {}, manual: [], people: {}, bodies: {} }
}

export function extendLandmarks(saved: Landmarks | undefined, fresh: Landmarks) {
  return {
    faces: saved?.faces.length ? saved.faces : fresh.faces,
    bodies: saved?.bodies.length ? saved.bodies : fresh.bodies,
  }
}

export function fillMissingFaces(edit: Edit, fresh: Landmarks): Edit {
  const prev = edit.portrait
  if (!prev || prev.landmarks.faces.length) return edit
  if (!fresh.faces.length) throw Error('未检测到清晰人脸，已保留原有调整。')
  const landmarks = { ...prev.landmarks, faces: fresh.faces }
  return { ...edit, portrait: { ...prev, landmarks } }
}

export function initialRepair(edit: Edit, who: number | null) {
  const prev = edit.portrait
  const own = who === null ? undefined : prev?.people[who]
  const changed =
    own?.acne !== undefined ||
    own?.spots !== undefined ||
    prev?.manual.some((k) => k === 'acne' || k === 'spots') ||
    prev?.values.acne ||
    prev?.values.spots
  return !changed && !(who === null ? edit.repair?.manual : edit.repair?.people?.[who])
}

// A first individual choice creates a classic container for all other faces.
// Only suggest a method for a genuinely untouched face. Do not write a layer
// until the user applies an adjustment or explicitly picks a mode.
export function suggestedRepair(edit: Edit, who: number | null, method: string, available: boolean) {
  if (!available || who === -1 || (method !== 'neural' && method !== 'hybrid')) return
  if (!initialRepair(edit, who)) return
  const layer = edit.repair
  if (
    layer &&
    (who === null ||
      layer.manual ||
      layer.mode !== 'classic' ||
      !Object.keys(layer.people ?? {}).length ||
      layer.patches.some((p) => p.face === who))
  )
    return
  return method
}

// This is a geometric limitation, distinct from model or decode failures.
export class FacePatchUnavailable extends Error {
  constructor() {
    super('所选人脸太小或不够清晰，建议换用大图或手动点修')
    this.name = 'FacePatchUnavailable'
  }
}

// Keep the earlier, often higher-resolution, patches for the other people.
// A missing result for the selected subject must not report another's success.
export async function fillPatches(
  points: Landmarks,
  previous: RepairPatch[],
  only: number | undefined,
  build: (face: Point[], index: number) => Promise<RepairPatch | null>,
) {
  const covered = new Set(previous.map((p) => p.face))
  const patches = previous.slice()
  for (const [i, face] of points.faces.entries()) {
    if (covered.has(i) || (only !== undefined && only !== i)) continue
    const patch = await build(face, i)
    if (patch) patches.push({ ...patch, face: i })
  }
  if (only === undefined ? !patches.length : !patches.some((p) => p.face === only))
    throw new FacePatchUnavailable()
  return patches
}
