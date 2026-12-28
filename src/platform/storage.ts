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
const queue = createSaveQueue(
  (library) => desktop ? assets.save(library, desktop.save, desktop.saveDelta) : write('library-v1', library),
  desktop ? 150 : 0,
)
export async function loadLibrary() {
  const snapshot = desktop ? await desktop.load('workspace') : await get<Library | undefined>('library-v1')
  if (!snapshot) return
  if (
    !Array.isArray(snapshot.projects) ||
    !snapshot.projects.some((p) => p.id === snapshot.active && !p.trashed) ||
    !snapshot.projects.every((p) => Array.isArray(p.photos)) ||
    !Array.isArray(snapshot.presets)
  )
    throw Error('项目目录无效')
  return queue.restored(desktop ? assets.restore(snapshot) : validatePreviews(snapshot))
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
export async function loadFile(id: string, fbdd = 0, recover = false, signal?: AbortSignal, cacheOnly = false) {
  signal?.throwIfAborted()
  if (desktop) {
    const data = await fetch(
      '/photo/' +
        encodeURIComponent(id) +
        (fbdd || recover || cacheOnly ? '?fbdd=' + fbdd : '') +
        (recover ? '&recover=1' : '') +
        (cacheOnly ? '&cacheOnly=1' : ''),
      { signal },
    )
    if (!data.ok) throw new Error('原片离线、无法解码或已移动')
    return data.blob()
  }
  const file = temporary.get(id) ?? (await get<unknown>(id))
  signal?.throwIfAborted()
  if (!(file instanceof Blob)) throw Error('浏览器中未找到原片')
  return file
}
