import type { exportResidentRevision, revisionOf } from '../../engine/precision/input'
import type { DesktopBridge } from '../../platform/desktop'
import { usesPrecisionInput, type OutputEncoder, type OutputRequest } from './encodeOutput.ts'

type Request = OutputRequest & { name: string }
type SourceCache = Pick<DesktopBridge, 'cachedExportRaws'> & {
  resident: typeof exportResidentRevision
  revision: typeof revisionOf
}

// Exclusive writes can turn A.jpg into A_2.jpg if A.jpg already exists.
// Do not jump an earlier request that could claim the same file, in either
// direction. Very long names may also collide after filesystem truncation.
function prioritize<T extends Request>(batch: T[], hits: Set<string>, desktop: boolean) {
  if (!hits.size) return batch
  const ready: T[] = [], rest: T[] = []
  const waiting = new Set<string>(), parents = new Set<string>()
  const utf8 = new TextEncoder()
  for (const item of batch) {
    if (desktop && utf8.encode(item.name).length > 238) return batch // 255 minus "_"+16 digits
    const stem = item.name.slice(0, item.name.lastIndexOf('.')).normalize('NFC').toLowerCase()
    const parent = stem.replace(/_(?:[2-9]|[1-9]\d+)$/, '')
    if (hits.has(item.photo.id) && (!desktop || (!waiting.has(stem) && !parents.has(stem) && !waiting.has(parent)))) {
      ready.push(item)
    } else {
      rest.push(item)
      waiting.add(stem)
      parents.add(parent)
    }
  }
  return ready.concat(rest)
}

// Hints never pin a frame, start a decode or replace the checks on the actual
// read. In the browser only the single output proof can move ahead.
export async function* exportQueue<T extends Request>(
  batch: T[], encoder: OutputEncoder, signal: AbortSignal, cache?: SourceCache,
) {
  const trial = encoder.beginBatch(batch)
  const hits = new Set<string>()
  const checked = batch.length > 1 && trial && await encoder.checkRevision(trial.pending.photo, signal).catch(() => false)
  if (checked && !trial.failed) hits.add(trial.pending.photo.id)

  // Release an exact encoded proof to the writer before waiting for source
  // metadata. A conflicting name must stay in the ordinary stable queue.
  const first = cache && checked && trial.exact && !trial.failed &&
    prioritize(batch, hits, true)[0] === trial.pending ? trial.pending : undefined
  const rest = first ? batch.filter(item => item !== first) : batch
  async function rank(signal: AbortSignal) {
    if (rest.length < 2 || !cache) return prioritize(rest, hits, !!cache)
    const standardRaws = []
    for (const request of rest) {
      if (signal.aborted) return rest
      const { photo } = request
      // A delivery preset can change the input. A verified trial needs no
      // source, even if it already failed the requested JPEG limit.
      if (request.look || (checked && trial?.pending === request)) continue
      // Checking effects can unpack a LUT. Only RAW has a second cache
      // worth checking when there is no resident RGB16 source.
      const revision = cache.resident(photo)
      if (!revision && !photo.raw) continue
      if (usesPrecisionInput(request)) {
        if (revision && revision === await cache.revision(photo, signal).catch(() => undefined) &&
            revision === cache.resident(photo)) hits.add(photo.id)
      } else if (photo.raw) {
        const { fbdd = 0, recover = false } = photo.edit.develop ?? {}
        standardRaws.push({ id: photo.id, fbdd, recover })
      }
    }
    if (standardRaws.length && !signal.aborted && cache.cachedExportRaws) {
      const cached = await cache.cachedExportRaws(standardRaws).catch(() => [])
      for (const id of cached) hits.add(id)
    }
    return prioritize(rest, hits, true)
  }
  let position = 0
  let order: T[] | undefined
  if (signal.aborted) return
  // Only the scheduling hints are optional. A slow filesystem or IPC
  // must not hold up a batch. Actual reads still verify every revision.
  const hints = new AbortController()
  const stop = () => hints.abort()
  const fallback = new Promise<T[]>(resolve => {
    hints.signal.addEventListener('abort', () => resolve(rest), { once: true })
  })
  signal.addEventListener('abort', stop, { once: true })
  const timeout = setTimeout(stop, 250)
  const pending = Promise.race([rank(hints.signal), fallback]).catch(() => rest).then(items => {
    clearTimeout(timeout)
    signal.removeEventListener('abort', stop)
    return order = items
  })
  if (first) {
    // The writer can prefetch only once the next file is known. It must
    // never wait for a hint while holding a completed Blob.
    yield { position: position++, request: first, get next() { return order?.[0] } }
    if (signal.aborted) return
  }
  const items = await pending
  for (const [i, request] of items.entries()) {
    if (signal.aborted) return
    yield { position: position++, request, next: items[i + 1] }
  }
}
