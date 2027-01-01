import { sameEdit } from './equality.ts'
import { splitPhotoName } from './copyNames.ts'
import type { Library, Photo, Project } from './model'

export type PhotoChange = {
  title: string
  before: Photo[]
  after: Photo[]
  // A copy creation records only the new rows, their neighbours and selection.
  // Imports added later must survive undo, redo and jumps across this step.
  copies?: { sources: string[]; selection: string[] }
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

// Export is not an undoable edit. Also remember the exact version in the undo
// stack so redoing an edit or restoring a virtual copy brings its status back.
export function rememberExports(actions: PhotoChange[], completed: Photo[]) {
  const saved = new Map(completed.map((p) => [p.id, p]))
  const mark = (p: Photo) => (!p.exported && sameVersion(saved.get(p.id), p) ? { ...p, exported: true } : p)
  return actions.map((action) => ({
    ...action,
    before: action.before.map(mark),
    after: action.after.map(mark),
  }))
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

export function replay(photos: Photo[], actions: PhotoChange[], from: number, to: number, selected: string[] = []) {
  let rows = photos
  let selection: string[] | undefined
  const affected = new Set<string>()
  const direction = to < from ? -1 : 1
  for (let i = from; i !== to; i += direction) {
    const action = actions[direction < 0 ? i - 1 : i]
    if (!action) throw Error('历史位置无效')
    for (const photo of action.after) affected.add(photo.id)
    if (action.copies) {
      const ids = action.after.map((q) => q.id)
      if (direction < 0) {
        const removed = new Set(ids)
        rows = rows.filter((p) => !removed.has(p.id))
        selection = action.copies.selection
      } else {
        rows = withCopies(rows, action.copies.sources, action.after)
        selection = ids
      }
    } else {
      const updates = new Map((direction < 0 ? action.before : action.after).map((q) => [q.id, q]))
      // Follow only the final step. Renaming a secondary copy, like a batch,
      // keeps the user's selection and any restored copy selection intact.
      if (i + direction === to && updates.size === 1 && action.before[0].name === action.after[0].name) {
        const id = action.after[0].id
        const prior = selection ?? selected
        if (prior[0] === id) selection = prior
        else selection = prior.includes(id) ? [id, ...prior.filter(key => key !== id)] : [id]
      }
      rows = rows.map((p) => {
        const q = updates.get(p.id)
        if (!q) return p
        return q.exported !== p.exported && sameVersion(q, p) ? { ...q, exported: p.exported } : q
      })
    }
  }
  return { photos: rows, selection, affected: affected.size }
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
