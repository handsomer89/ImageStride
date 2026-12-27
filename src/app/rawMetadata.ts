import type { Library, Photo } from '../core/model'
import { activeProject, type PhotoChange } from '../core/photoHistory.ts'
import type { CameraInfo } from '../engine/develop/settings'

const isoKnown = (iso?: number) => iso !== undefined && Number.isFinite(iso) && iso > 0
export function needsCamera(photo?: Photo) {
  return !!photo?.raw && (!isoKnown(photo.camera?.iso) || typeof photo.camera?.bayer !== 'boolean')
}

// The decoder owns the shooting metadata. It can arrive after a change of
// rating, an edit or an export, so patch the live photo, never the old snapshot.
export function backfillCamera(library: Library, projectId: string, source: Photo, info: CameraInfo) {
  const project = activeProject(library, projectId)
  if (!project || !source.raw) return
  const matches = (p: Photo) =>
    p.id === source.id &&
    !!p.raw &&
    p.width === source.width &&
    p.height === source.height &&
    p.thumb === source.thumb
  const current = project.photos.find(matches)
  if (!current || !needsCamera(current)) return
  const previous = current.camera
  const addISO = !isoKnown(previous?.iso) && isoKnown(info.iso)
  const addBayer = typeof previous?.bayer !== 'boolean' && typeof info.bayer === 'boolean'
  if (!addISO && !addBayer && (previous || !Object.keys(info).length)) return
  const camera = { ...info, ...previous }
  if (addISO) camera.iso = info.iso
  if (addBayer) camera.bayer = info.bayer

  function fill(rows: Photo[]) {
    const index = rows.findIndex(matches)
    if (index < 0) return rows
    const next = rows.slice()
    next[index] = { ...rows[index], camera }
    return next
  }
  return {
    library: {
      ...library,
      projects: library.projects.map((p) => (p === project ? { ...p, photos: fill(p.photos) } : p)),
    },
    // A metadata refresh must never become a history step. Keep both sides
    // of older edits (including virtual-copy creation) on the same camera.
    remember(actions: PhotoChange[]) {
      return actions.map((action) => {
        const before = fill(action.before)
        const after = fill(action.after)
        return before === action.before && after === action.after ? action : { ...action, before, after }
      })
    },
  }
}
