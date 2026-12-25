import type { Library } from '../core/model'
import { desktop } from './desktop'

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
const stored = new Set<string>()
let writes: Promise<void> = Promise.resolve()
function remember(library: Library) {
  stored.clear()
  for (const p of library.projects) for (const photo of p.photos) stored.add(photo.id)
}
export async function loadLibrary() {
  if (!desktop) return get<Library | undefined>('library-v1')
  const library = await desktop.load()
  if (library) remember(library)
  return library
}
export function saveLibrary(library: Library) {
  if (!desktop) return write('library-v1', library)
  writes = writes
    .catch(() => {})
    .then(async () => {
      const projects = library.projects.map((p) => ({
        ...p,
        photos: p.photos.map((photo) => (stored.has(photo.id) ? { ...photo, thumb: '' } : photo)),
      }))
      await desktop!.save({ ...library, projects })
      remember(library)
    })
  return writes
}
export const flush = () => writes
const temporary = new Map<string, File>()
// Commit the new manifest and remove only the selected browser copies atomically.
export async function removePhotos(library: Library, ids: string[], transient: boolean) {
  if (desktop) return saveLibrary(library)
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
          for (const p of saved.projects) {
            p.photos = p.photos.filter((photo) => !ids.includes(photo.id))
            if (ids.includes(p.current)) p.current = p.photos[0]?.id ?? ''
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
export async function loadFile(id: string) {
  if (desktop) {
    const data = await fetch('/photo/' + encodeURIComponent(id))
    if (!data.ok) throw new Error('原片离线、无法解码或已移动')
    return data.blob()
  }
  return temporary.get(id) ?? (await get<Blob>(id))
}
