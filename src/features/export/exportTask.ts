import { sameEdit } from '../../core/equality.ts'
import type { Library, Photo } from '../../core/model'
import type { OutputFormat } from './exportPresets'

export type ExportTask = {
  projectId: string
  photoIds: string[]
  kind: 'running' | 'paused' | 'failed' | 'done'
  total: number
  finished: number
  failed: number
  incomplete?: number
  fallbacks?: number
  percent: number
}

export type Receipt = {
  backend?: import('../../engine/precision/pipeline').PrecisionBackend
  fallback?: string
  format?: OutputFormat
  name: string
  folder: string
  width: number
  height: number
  bytes?: number
  quality?: number
  warnings?: string[]
}

// Edits are immutable. Don't deep-copy large masks or close over the whole library.
export function captureExport(projectId: string, projectName: string, items: Photo[]) {
  return { projectId, projectName, photos: items.slice(), photoIds: items.map((p) => p.id) }
}

export function pendingPhotos(photos: Photo[], written: ReadonlyMap<string, Receipt>, pending: string[]) {
  const ids = new Set(pending)
  return photos
    .map((photo, index) => ({ photo, index }))
    .filter(({ photo }) => !written.has(photo.id) && (!ids.size || ids.has(photo.id)))
}

// Run as a functional library update. A later edit, relink, deletion, project
// switch, rating or import may have happened while an output was being written.
export function markExported(library: Library, projectId: string, completed: Photo[]): Library {
  const project = library.projects.find((p) => p.id === projectId)
  if (!project || !completed.length) return library
  const snapshots = new Map(completed.map((p) => [p.id, p]))
  let changed = false
  const photos = project.photos.map((p) => {
    const original = snapshots.get(p.id)
    if (!original || p.exported) return p
    if (
      p.width !== original.width ||
      p.height !== original.height ||
      p.thumb !== original.thumb ||
      p.transparent !== original.transparent ||
      p.sample !== original.sample ||
      p.raw !== original.raw ||
      p.precisionSource !== original.precisionSource ||
      !sameEdit(p.edit, original.edit)
    )
      return p
    changed = true
    return { ...p, exported: true }
  })
  if (!changed) return library
  return { ...library, projects: library.projects.map((p) => (p === project ? { ...p, photos } : p)) }
}
