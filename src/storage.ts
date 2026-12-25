import type { Library } from './model'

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
export const loadLibrary = () => get<Library | undefined>('library-v1')
export const saveLibrary = (library: Library) => write('library-v1', library)
const temporary = new Map<string, File>()
// Commit the new manifest and remove only the selected browser copies atomically.
export async function removePhotos(library: Library, ids: string[], transient: boolean) {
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
  return temporary.get(id) ?? (await get<Blob>(id))
}
