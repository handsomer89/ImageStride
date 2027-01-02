import type { Library, Photo } from '../core/model'
import { activeProject } from '../core/photoHistory.ts'
import type { CameraInfo } from '../engine/develop/settings'

const isoKnown = (iso?: number) => iso !== undefined && Number.isFinite(iso) && iso > 0
export function needsCamera(photo?: Photo) {
  return !!photo?.raw && !isoKnown(photo.camera?.iso)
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
  const addISO = isoKnown(info.iso)
  if (!addISO && (previous || !Object.keys(info).length)) return
  const camera = { ...info, ...previous }
  if (addISO) camera.iso = info.iso

  const photos = project.photos.map(p => p === current ? { ...p, camera } : p)
  return {
    ...library,
    projects: library.projects.map((p) => (p === project ? { ...p, photos } : p)),
  }
}
