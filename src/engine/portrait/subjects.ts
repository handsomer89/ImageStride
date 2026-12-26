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
    throw Error('所选人脸太小或不够清晰，建议换用大图或手动点修')
  return patches
}
