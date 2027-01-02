import { sameEdit } from './equality.ts'
import { splitPhotoName } from './copyNames.ts'
import type { Library, Photo, Project } from './model'

type PhotoChange = { title: string; before: Photo[]; after: Photo[] }
type Step = { title: string; photo: Photo }
export type Histories = Map<string, { steps: Step[]; position: number }>

// An untouched photo needs no stored history. Steps refer to immutable versions,
// so a batch does not pin the rest of the project in each photo's history.
export function historyFor(histories: Histories, photo?: Photo) {
  return (photo && histories.get(photo.id)) ?? {
    steps: photo ? [{ title: '起始状态', photo }] : [],
    position: 0,
  }
}

export function recordChange(histories: Histories, { title, before, after }: PhotoChange) {
  after.forEach((photo, i) => {
    const { steps, position } = historyFor(histories, before[i])
    // Keep sixty undoable steps plus the oldest reachable state.
    const next = steps.slice(Math.max(0, position - 59), position + 1)
    next.push({ title, photo })
    histories.set(photo.id, { steps: next, position: next.length - 1 })
  })
}

// An asynchronous edit was calculated for a specific photo version. Metadata
// and export receipts may have changed in the meantime without changing pixels.
function sameVersion(previous: Photo | undefined, current: Photo) {
  return (
    previous &&
    previous.thumb === current.thumb &&
    previous.width === current.width &&
    previous.height === current.height &&
    previous.sample === current.sample &&
    previous.raw === current.raw &&
    previous.precisionSource === current.precisionSource &&
    sameEdit(previous.edit, current.edit)
  )
}

export function activeProject(library: Library, id: string) {
  if (library.active === id) return library.projects.find((p) => p.id === id && !p.trashed)
}

export function prepareChange(source: Project, library: Library, title: string, patch: (p: Photo) => Photo) {
  const live = activeProject(library, source.id)
  if (!live) return
  const base = live.photos === source.photos ? undefined : new Map(source.photos.map((p) => [p.id, p]))
  const before: Photo[] = []
  const after: Photo[] = []
  const photos = live.photos.map((p) => {
    if (base && !sameVersion(base.get(p.id), p)) return p
    const q = patch(p)
    if (q === p || (q.name !== p.name && !p.copyOf)) return p
    const edited = !sameEdit(p.edit, q.edit)
    if (!edited && p.name === q.name && !!p.favorite === !!q.favorite && p.label === q.label) return p
    const next = { ...q, exported: edited ? false : p.exported }
    before.push(p)
    after.push(next)
    return next
  })
  if (after.length) return { photos, action: { title, before, after } }
}

// An export may complete while its version is on either side of the cursor.
export function rememberExports(histories: Histories, completed: Photo[]) {
  for (const saved of completed) {
    const history = histories.get(saved.id)
    if (!history) continue
    const steps = history.steps.map(step => !step.photo.exported && sameVersion(saved, step.photo)
      ? { ...step, photo: { ...step.photo, exported: true } } : step)
    histories.set(saved.id, { ...history, steps })
  }
}

export function withCopies(photos: Photo[], sources: string[], copies: Photo[]) {
  const after = new Map(sources.map((id, i) => [id, copies[i]]))
  return photos.flatMap((p) => (after.has(p.id) ? [p, after.get(p.id)!] : [p]))
}

export function prepareCopies(source: Project, library: Library, sources: string[], copies: Photo[]) {
  const live = activeProject(library, source.id)
  if (!live || !copies.length || sources.length !== copies.length) return
  const base = new Map(source.photos.map((p) => [p.id, p]))
  const current = new Map(live.photos.map((p) => [p.id, p]))
  for (const id of sources) {
    const row = current.get(id)
    if (!row || !sameVersion(base.get(id), row)) return
  }
  return withCopies(live.photos, sources, copies)
}

export function jumpTo(histories: Histories, project: Project, position: number) {
  const { current, photos } = project
  const history = histories.get(current)
  const target = history?.steps[position]?.photo
  if (!history || !target || position === history.position) return
  const index = photos.findIndex(p => p.id === current)
  if (index < 0) return
  // Deferred camera metadata belongs to the source, independent of the edit.
  const { camera } = photos[index]
  const rows = photos.slice()
  rows[index] = camera === target.camera ? target : { ...target, camera }
  histories.set(current, { ...history, position })
  return rows
}
export function cloneName(name: string, existing: Set<string>) {
  const { stem, extension: ext } = splitPhotoName(name)
  const first = stem.replace(/_副本(?:_\d+)?$/, '') + '_副本'
  let n = 1,
    result = first + ext
  while (existing.has(result.toLowerCase())) result = first + '_' + ++n + ext
  existing.add(result.toLowerCase())
  return result
}
