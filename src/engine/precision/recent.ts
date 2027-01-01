import type { Memory } from '../analysisSize.ts'
import { rasters } from '../rasterBudget.ts'
import { previewHeadroom } from '../previewMemory.ts'

const MiB = 1024 ** 2

// Cache ceilings, never preallocation. The ordinary cache has a separate
// allowance. A returning user should not trigger a burst of full-resolution reads.
export function recentPhotoBudget(
  memory: Memory | undefined, compact: boolean, automatic: boolean, workingBytes = 0, background = false,
) {
  const room = previewHeadroom(memory, workingBytes)
  if (!room || !memory || (compact && !automatic))
    return { bytes: 0, count: 0, sourceBytes: 0 }
  const limit = background ? 256 : memory.ramGiB * 256
  const bytes = Math.floor(Math.min(limit * MiB, room * (background ? 0.15 : 0.45)))
  return {
    bytes,
    // Bound unmeasured canvas/worker bookkeeping even for tiny proxies.
    // A typical 2048 x 1365 RGB16 proxy + both canvases already costs 37 MiB.
    count: Math.ceil(bytes / (32 * MiB)),
    sourceBytes: background ? 0 : Math.floor(bytes * 0.75),
  }
}

type Entry<T> = { value: T; bytes: number; unpin: () => void; loan?: number }

// Preserve the ready view ahead of its much larger RGB16 buffer. Taking an
// entry hands the worker and any retained source back to the active workspace.
export class RecentPhotos<T extends { source?: { data: ArrayBuffer } }> {
  private entries = new Map<string, Entry<T>>()
  private budget = recentPhotoBudget(undefined, false, false)
  private release: (value: T) => void
  private selected?: string
  private used = 0

  constructor(release: (value: T) => void) {
    this.release = release
  }
  get bytes() { return this.used }

  // Layout effects announce the destination before the old workspace
  // retires. Even a one-photo budget can then handle A → B → A.
  select(key?: string) { this.selected = key }

  resize(budget: ReturnType<typeof recentPhotoBudget>) {
    this.budget = budget
    this.trim()
  }
  peek(key: string) {
    return this.selected === key ? undefined : this.entries.get(key)?.value
  }
  private adjust(entry: Entry<T>, delta: number) {
    entry.bytes += delta
    this.used += delta
    const release = entry.unpin
    entry.unpin = rasters.retain(entry.bytes)
    release()
  }

  // Only the display stays parked while the output worker owns the source.
  // A switch, replacement or pressure trim permanently cancels its return.
  borrow(key: string) {
    const entry = this.entries.get(key)
    if (!entry || this.selected === key || !entry.value.source?.data.byteLength) return
    const source = entry.value.source as NonNullable<T['source']>
    const bytes = source.data.byteLength
    entry.value.source = undefined
    entry.loan = bytes
    this.adjust(entry, -bytes)
    return { source, restore: (frame?: T['source']) => {
      if (this.entries.get(key) !== entry || !entry.loan) return
      entry.loan = undefined
      if (frame?.data.byteLength === bytes && this.selected !== key) {
        entry.value.source = frame
        this.adjust(entry, bytes)
        this.trim(this.selected)
      } else if (!entry.bytes) this.drop(key)
    } }
  }
  take(key: string, handoff?: (unpin: () => void) => void) {
    const entry = this.entries.get(key)
    if (!entry) return
    this.entries.delete(key)
    this.used -= entry.bytes
    if (handoff) handoff(entry.unpin)
    else entry.unpin()
    return entry.value
  }
  private drop(key: string) {
    const value = this.take(key)
    if (value) this.release(value)
  }
  store(key: string, value: T, display: number) {
    this.drop(key)
    const bytes = display + (value.source?.data.byteLength ?? 0)
    if (!Number.isSafeInteger(bytes) || bytes <= 0 || display > this.budget.bytes || !this.budget.count)
      return this.release(value)
    const entry = { value, bytes, unpin: rasters.retain(bytes) }
    this.entries.set(key, entry)
    this.used += bytes
    this.trim(this.selected)
  }
  private trim(destination?: string) {
    const keys = [...this.entries.keys()].filter(key => key !== destination)
    const limit = this.budget.bytes + (destination ? this.entries.get(destination)?.bytes ?? 0 : 0)
    while (keys.length > this.budget.count) this.drop(keys.shift()!)
    const sizeOf = ({ source }: T) => source?.data.byteLength ?? 0
    const originals = keys.filter(key => sizeOf(this.entries.get(key)!.value))
    let originalBytes = originals.reduce((n, key) => n + sizeOf(this.entries.get(key)!.value), 0)
    const newest = this.entries.get(keys.at(-1)!)
    for (const key of originals) {
      const entry = this.entries.get(key)!
      const size = sizeOf(entry.value)
      // Preserve a recent working set for fit colour and export. Prefer
      // dropping stale displays if another eviction would bring the source buffers
      // below half the allowance. An oversized pair can still shed its source.
      const keep = newest && newest.bytes <= this.budget.bytes && originalBytes - size < this.budget.bytes / 2
      if (originalBytes <= this.budget.sourceBytes && (this.used <= limit || keep)) break
      entry.value.source = undefined
      originalBytes -= size
      this.adjust(entry, -size)
      if (!entry.bytes) this.drop(key)
    }
    for (const key of keys) {
      const entry = this.entries.get(key)
      if (!entry) continue
      if (entry.loan && (this.used + entry.loan > limit || originalBytes + entry.loan > this.budget.sourceBytes))
        entry.loan = undefined
      if (this.used > limit || (!entry.bytes && !entry.loan)) this.drop(key)
    }
  }
  clear() {
    for (const key of this.entries.keys()) this.drop(key)
  }
}
