import { validPreview, type PresetPreview } from '../../core/presets/preview.ts'
import type { SavedWorkflow } from './workflowLibrary.ts'

const storeName = 'pairs'
let database: Promise<IDBDatabase> | undefined
function open() {
  return (database ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('ImageStride-workflow-previews', 1)
    request.onupgradeneeded = () => request.result.createObjectStore(storeName)
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  }))
}

async function loadPreviews(codes: string[], needed: (code: string) => boolean) {
  const previews = new Map<string, PresetPreview>()
  const db = await open()
  return new Promise<Map<string, PresetPreview>>((resolve, reject) => {
    const tx = db.transaction(storeName)
    const store = tx.objectStore(storeName)
    for (const code of codes) {
      if (!needed(code)) continue
      const request = store.get(code)
      request.onsuccess = () => {
        if (needed(code) && validPreview(request.result)) previews.set(code, request.result)
      }
    }
    tx.oncomplete = () => resolve(previews)
    tx.onabort = () => reject(tx.error)
  })
}

type Slot = { pair?: PresetPreview; listeners: Set<() => void> }
export type PreviewReader = ReturnType<typeof createPreviewReader>

// A single view can use the same pair in the title, a card and the comparison.
// Keep only subscribed versions. Small batches let a fast scroll discard work
// before IndexedDB reads and validates the next group of images.
export function createPreviewReader(read = loadPreviews) {
  const active = new Map<string, Slot>()
  const queued = new Set<string>()
  let running = false
  async function drain() {
    running = true
    await Promise.resolve()
    while (queued.size) {
      const batch = new Map<string, Slot>()
      for (const code of queued) {
        queued.delete(code)
        const slot = active.get(code)
        if (slot?.listeners.size && !slot.pair) batch.set(code, slot)
        if (batch.size === 4) break
      }
      if (!batch.size) continue
      const needed = (code: string) => {
        const slot = active.get(code)
        return slot === batch.get(code) && !!slot?.listeners.size && !slot.pair
      }
      const pairs = await read([...batch.keys()], needed).catch(() => undefined)
      if (!pairs) continue
      for (const [code, pair] of pairs) {
        if (!needed(code)) continue
        const slot = batch.get(code)!
        slot.pair = pair
        slot.listeners.forEach((notify) => notify())
      }
    }
    running = false
  }
  return {
    get: (code: string) => active.get(code)?.pair,
    subscribe(code: string, listener: () => void, initial?: PresetPreview) {
      const slot = active.get(code) ?? { pair: initial, listeners: new Set<() => void>() }
      if (!active.has(code)) {
        active.set(code, slot)
        if (!initial) {
          queued.add(code)
          if (!running) void drain()
        }
      } else if (!slot.pair && initial) {
        slot.pair = initial
        slot.listeners.forEach((notify) => notify())
      }
      slot.listeners.add(listener)
      return () => {
        slot.listeners.delete(listener)
        // A selection can move a card's subscription into the title during
        // the same React commit. Reuse its pair without a second read.
        queueMicrotask(() => {
          if (slot.listeners.size || active.get(code) !== slot) return
          active.delete(code)
          queued.delete(code)
        })
      }
    },
  }
}

// Never derive the list of workflows from cache keys, even if the app closed
// before cleanup finished.
export async function savePreviews(items: SavedWorkflow[]) {
  const db = await open()
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite')
    const store = tx.objectStore(storeName)
    const request = store.getAllKeys()
    request.onsuccess = () => {
      const stored = new Set(request.result)
      const keep = new Set<string>()
      for (const { code, preview } of items) {
        if (!code) continue
        keep.add(code)
        if (!stored.has(code) && validPreview(preview)) {
          store.put(preview, code)
          stored.add(code)
        }
      }
      for (const key of stored) if (typeof key !== 'string' || !keep.has(key)) store.delete(key)
    }
    tx.oncomplete = () => resolve()
    tx.onabort = () => reject(tx.error)
  })
}
