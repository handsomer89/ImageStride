import { stripRawSettings } from '../engine/develop/settings.ts'
import { initializePresets, readShelf, shelfKey } from '../core/presets/library'
import type { Library } from '../core/model'
import { desktop } from './desktop'
import { createAssetSession, validatePreviews } from './assets'
import { createSaveQueue } from './saveQueue'

let database: Promise<IDBDatabase> | undefined
function open() {
  return (database ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('ImageStride-local', 1)
    request.onupgradeneeded = () => request.result.createObjectStore('assets')
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  }))
}
async function get<T>(key: string): Promise<T> {
  const db = await open()
  return new Promise((resolve, reject) => {
    const req = db.transaction('assets').objectStore('assets').get(key)
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}
async function write(key: string, value: unknown) {
  const db = await open()
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction('assets', 'readwrite')
    tx.oncomplete = () => resolve()
    tx.onabort = () => reject(tx.error)
    tx.objectStore('assets').put(value, key)
  })
}
const assets = createAssetSession()
// The transport session owns just the active document. Global presets may
// share a LUT with a photo, but cannot lend it a project-local asset ID.
const none: Library['presets'] = []
const globals = createAssetSession(true)
let presetRevision = ''
export const knownPresets = () => presetRevision
let savedPresets: Library['presets'] | undefined
let savedProject: Library['projects'][number] | undefined
function documentOf(library: Library) {
  const project = library.projects.find(p => p.id === library.active)!
  return { active: library.active, projects: [project], presets: none }
}

async function persist(library: Library) {
  if (library.projectFiles?.standby) return
  if (!desktop) return write('library-v1', library)
  if (!library.projectFiles || library.projectFiles.legacy || !desktop.saveDelta)
    return assets.save(library, desktop.save, desktop.saveDelta)
  const current = documentOf(library)
  if (current.projects[0] !== savedProject) {
    await assets.save(current, desktop.save, desktop.saveDelta)
    savedProject = current.projects[0]
  }
  if (library.projectFiles.presetStatus !== 'unavailable' && savedPresets !== library.presets && desktop.savePresets) {
    const save = desktop.savePresets
    await globals.save({ active: '', projects: [], presets: library.presets, presetEdition: library.presetEdition },
      desktop.save, async change => (presetRevision = await save(change)))
    savedPresets = library.presets
  }
}

const queue = createSaveQueue(
  persist,
  desktop ? 150 : 0,
)
export async function loadLibrary() {
  const snapshot = desktop ? await desktop.load('workspace') : await get<Library | undefined>('library-v1')
  if (!snapshot) return
  return restoreLibrary(snapshot)
}

export function seedPresets(initial: Library) {
  if (!initial.projectFiles?.standby && !initial.projectFiles?.presetStatus && initial.presetEdition !== 2) {
    const seeded = initializePresets(initial, readShelf(localStorage.getItem(shelfKey), initial.presets))
    initial = seeded.library
    try {
      localStorage.setItem(shelfKey, JSON.stringify(seeded.shelf))
    } catch {
      // Categories are optional. Keep all presets accessible in the local library.
    }
  }
  return initial
}

export function restoreLibrary(snapshot: Library & {
  revisionV2?: string; editAssetsV1?: [string, string][]
  presetRevision?: string; presetAssets?: [string, string][]
}) {
  if (snapshot.projectFiles?.standby && snapshot.active === '' &&
      snapshot.projects.every(p => p.summary && p.photos.length === 0)) return queue.restored(snapshot)
  if (
    !Array.isArray(snapshot.projects) ||
    !snapshot.projects.some((p) => p.id === snapshot.active && !p.trashed) ||
    !snapshot.projects.every((p) => Array.isArray(p.photos)) ||
    !Array.isArray(snapshot.presets)
  )
    throw Error('项目目录无效')
  for (const project of snapshot.projects) for (const photo of project.photos) stripRawSettings(photo.edit)
  for (const preset of snapshot.presets) stripRawSettings(preset)
  if (snapshot.projectFiles && !snapshot.projectFiles.legacy) {
    const { revisionV2, editAssetsV1, presetRevision: incoming, presetAssets, ...library } = snapshot
    const active = assets.restore({ ...documentOf(snapshot), revisionV2, editAssetsV1 }).projects[0]
    savedProject = active
    if (!savedPresets || !incoming || incoming !== presetRevision) {
      savedPresets = globals.restore({ active: '', projects: [], presets: library.presets,
        revisionV2: incoming, editAssetsV1: presetAssets }).presets
      presetRevision = incoming ?? ''
    }
    return seedPresets(queue.restored({
      ...library, presets: savedPresets, projects: library.projects.map(p => p.id === active.id ? active : p),
    }))
  }
  return seedPresets(queue.restored(desktop ? assets.restore(snapshot) : validatePreviews(snapshot)))
}
export const saveLibrary = queue.save
export const flush = queue.flush
const temporary = new Map<string, File>()
export function hasTemporaryPhotos(library: Library) {
  return temporary.size > 0 && library.projects.some((p) => p.photos.some((photo) => temporary.has(photo.id)))
}
export function removePhotos(library: Library, ids: string[], transient: boolean) {
  if (desktop) return queue.remove(library)
  return queue.remove(library, (snapshot) => removeBrowserPhotos(snapshot, ids, transient))
}
// Commit the new manifest and remove only the selected browser copies atomically.
async function removeBrowserPhotos(library: Library, ids: string[], transient: boolean) {
  try {
    const db = await open()
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('assets', 'readwrite')
      tx.oncomplete = () => resolve()
      tx.onabort = () => reject(tx.error)
      const store = tx.objectStore('assets')
      if (!transient) store.put(library, 'library-v1')
      else {
        const previous = store.get('library-v1')
        previous.onsuccess = () => {
          const saved = previous.result as Library | undefined
          if (!saved) return
          const removed = new Set(ids)
          for (const p of saved.projects) {
            p.photos = p.photos.filter((photo) => !removed.has(photo.id))
            if (removed.has(p.current)) p.current = p.photos[0]?.id ?? ''
          }
          store.put(saved, 'library-v1')
        }
      }
      ids.forEach((id) => store.delete(id))
    })
  } catch (err) {
    if (!transient || ids.some((id) => !temporary.has(id) && !id.startsWith('summer-'))) throw err
  }
  ids.forEach((id) => temporary.delete(id))
}
export async function keepFile(id: string, file: File) {
  try {
    await write(id, file)
    return true
  } catch {
    temporary.set(id, file)
    return false
  }
}
// The optional delivery preset shares the same signal as the final render.
// Do not promote export-only RAW decodes into the editor's working set.
const exportReads = new WeakSet<AbortSignal>()
export function exportController() {
  const controller = new AbortController()
  exportReads.add(controller.signal)
  return controller
}

export async function loadFile(id: string, signal?: AbortSignal, cacheOnly = false) {
  signal?.throwIfAborted()
  if (desktop) {
    const query = cacheOnly ? '?cacheOnly=1' : signal && exportReads.has(signal) ? '?export=1' : ''
    const data = await fetch('/photo/' + encodeURIComponent(id) + query, { signal })
    if (!data.ok) throw new Error('原片离线、无法解码或已移动')
    return data.blob()
  }
  const file = temporary.get(id) ?? (await get<unknown>(id))
  signal?.throwIfAborted()
  if (!(file instanceof Blob)) throw Error('浏览器中未找到原片')
  return file
}
