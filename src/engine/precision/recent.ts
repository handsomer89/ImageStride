import type { Memory } from '../analysisSize.ts'
import { rasters } from '../rasterBudget.ts'
import { previewHeadroom } from '../previewMemory.ts'

const MiB = 1024 ** 2

// Cache ceilings, never preallocation. The ordinary cache has a separate
// allowance. A returning user should not trigger a burst of RAW reads.
export function recentRawBudget(
  memory: Memory | undefined, compact: boolean, automatic: boolean, workingBytes = 0, background = false,
) {
  const room = previewHeadroom(memory, workingBytes)
  if (!room || !memory || (compact && !automatic))
    return { bytes: 0, count: 0, originals: 0, sensorBytes: 0 }
  const small = compact || memory.ramGiB < 14
  const limit = Math.min(background ? 256 : small ? 2048 : 8192, memory.ramGiB * 256)
  const bytes = Math.floor(Math.min(limit * MiB, room * (background ? 0.15 : 0.45)))
  return {
    bytes,
    count: background ? 2 : small ? 12 : 32,
    originals: background ? 0 : small ? 6 : 16,
    sensorBytes: background ? 0 : Math.floor(bytes * 0.75),
  }
}

type Entry<T> = { value: T; bytes: number; unpin: () => void; loan?: number }

// Preserve the ready view ahead of its much larger sensor buffer. Taking an
// entry hands the worker and any retained RAW back to the active workspace.
export class RecentRaw<T extends { source?: { data: ArrayBuffer } }> {
  private entries = new Map<string, Entry<T>>()
  private budget = recentRawBudget(undefined, false, false)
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

  resize(budget: ReturnType<typeof recentRawBudget>) {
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

  // Only the display stays parked while the output worker owns the sensor.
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
  take(key: string) {
    const entry = this.entries.get(key)
    if (!entry) return
    this.entries.delete(key)
    this.used -= entry.bytes
    entry.unpin()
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
    this.entries.set(key, { value, bytes, unpin: rasters.retain(bytes) })
    this.used += bytes
    this.trim(this.selected)
  }
  private trim(destination?: string) {
    const keys = [...this.entries.keys()].filter(key => key !== destination)
    const limit = this.budget.bytes + (destination ? this.entries.get(destination)?.bytes ?? 0 : 0)
    while (keys.length > this.budget.count) this.drop(keys.shift()!)
    const originals = keys.filter(key => this.entries.get(key)?.value.source)
    let sensors = originals.reduce((n, key) => n + this.entries.get(key)!.value.source!.data.byteLength, 0)
    let count = originals.length
    for (const key of originals) {
      if (this.used <= limit && sensors <= this.budget.sensorBytes &&
        count <= this.budget.originals) break
      const entry = this.entries.get(key)!
      const size = entry.value.source!.data.byteLength
      entry.value.source = undefined
      sensors -= size
      count--
      this.adjust(entry, -size)
      if (!entry.bytes) this.drop(key)
    }
    for (const key of keys) {
      const entry = this.entries.get(key)
      if (!entry) continue
      if (entry.loan && (this.used + entry.loan > limit || sensors + entry.loan > this.budget.sensorBytes ||
        count >= this.budget.originals)) entry.loan = undefined
      if (this.used > limit || (!entry.bytes && !entry.loan)) this.drop(key)
    }
  }
  clear() {
    for (const key of this.entries.keys()) this.drop(key)
  }
}
