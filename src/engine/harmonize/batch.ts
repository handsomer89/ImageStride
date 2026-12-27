import type { Edit, Photo } from '../../core/model.ts'
import type { Meter } from './meter.ts'
import { propose, type Controls, type Plan } from './index.ts'

export type Reading = { meter: Meter } | { error: string }
export type Row = { id: string; reading?: Reading; plan?: Plan; included: boolean; individual?: number }
export const settingsFor = (controls: Controls, individual?: number) =>
  individual === undefined ? controls : { ...controls, strength: individual }
export function planBatch(
  photos: Photo[],
  reference: string,
  readings: ReadonlyMap<string, Reading>,
  excluded: ReadonlySet<string>,
  controls: Controls,
  strengths?: ReadonlyMap<string, number>,
) {
  const sample = readings.get(reference)
  const base = sample && 'meter' in sample ? sample.meter : undefined
  const items: { id: string; edit: Edit }[] = []
  const rows = new Map<string, Row>()
  const review: string[] = []
  let pending = 0,
    skipped = 0,
    unchanged = 0,
    protectedCount = 0,
    included = 0
  for (const photo of photos) {
    const { id } = photo
    if (id === reference || rows.has(id)) continue
    const reading = readings.get(id)
    const checked = !excluded.has(id)
    const individual = strengths?.get(id)
    const row: Row = { id, reading, included: checked, individual }
    rows.set(id, row)
    if (checked) included++
    if (!reading) {
      if (checked) pending++
      continue
    }
    if ('error' in reading) {
      if (checked) skipped++
      continue
    }
    if (!base) continue
    const plan = propose(photo.edit, reading.meter, base, settingsFor(controls, individual))
    row.plan = plan
    if (!checked) continue
    if (plan.review) review.push(id)
    if (plan.protected.length) protectedCount++
    if (plan.fields.length) items.push({ id, edit: plan.edit })
    else unchanged++
  }
  return {
    items,
    rows,
    review,
    base,
    included,
    pending,
    skipped,
    unchanged,
    protectedCount,
    ready: !!base && !pending && items.length > 0,
  }
}

// Decoding is deliberately serial. A new request joins an existing decode
// of the same photo. Jobs that did not start before disposal are skipped.
export function frameQueue<T>(load: (photo: Photo, signal: AbortSignal) => Promise<T>, limit = 3) {
  const controller = new AbortController()
  const { signal } = controller
  const buffer = new Map<string, T>()
  const pending = new Map<string, Promise<T>>()
  let tail: Promise<void> = Promise.resolve()
  function get(photo: Photo): Promise<T> {
    if (signal.aborted) return Promise.reject(signal.reason)
    const key = photo.id
    const same = pending.get(key)
    if (same) return same
    if (buffer.has(key)) {
      const cached = buffer.get(key)!
      buffer.delete(key)
      buffer.set(key, cached)
      return Promise.resolve(cached)
    }
    const next = tail.then(async () => {
      signal.throwIfAborted()
      const value = await load(photo, signal)
      signal.throwIfAborted()
      buffer.set(key, value)
      if (buffer.size > limit) buffer.delete(buffer.keys().next().value!)
      return value
    })
    const settle = () => {
      pending.delete(key)
    }
    tail = next.then(settle, settle)
    pending.set(key, next)
    return next
  }
  return {
    get,
    close: () => {
      controller.abort()
      buffer.clear()
    },
  }
}
