import type { Photo } from '../../core/model'
import type { DesktopBridge } from '../../platform/desktop'
import { usesLinearInput, type OutputEncoder, type OutputRequest } from './encodeOutput.ts'

type Request = OutputRequest & { name: string }
type RawCache = Pick<DesktopBridge, 'cachedExportRaws'> & {
  resident: (photo: Photo) => string | undefined
  revision: (photo: Photo, signal: AbortSignal) => Promise<string>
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
    if (hits.has(item.photo.id) && (!desktop || (!parents.has(stem) && !waiting.has(parent)))) {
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
export async function exportQueue<T extends Request>(
  batch: T[], encoder: OutputEncoder, signal: AbortSignal, raw?: RawCache,
) {
  const trial = encoder.beginBatch(batch)
  if (batch.length < 2) return batch
  const hits = new Set<string>()
  const checked = trial && await encoder.checkRevision(trial.pending.photo, signal).catch(() => false)
  if (checked && !trial.failed) hits.add(trial.pending.photo.id)
  if (raw) {
    const standard = []
    for (const request of batch) {
      if (signal.aborted) return batch
      const { photo } = request
      // An unresolved delivery preset can change the RAW decode and route.
      // An exact failed trial also consumes no RAW. Keep its original position.
      if (!photo.raw || request.look || (checked && trial.pending === request)) continue
      if (usesLinearInput(request)) {
        const revision = raw.resident(photo)
        if (revision && revision === await raw.revision(photo, signal).catch(() => undefined) &&
            revision === raw.resident(photo)) hits.add(photo.id)
      } else {
        const { fbdd = 0, recover = false } = photo.edit.develop ?? {}
        standard.push({ id: photo.id, fbdd, recover })
      }
    }
    if (standard.length && !signal.aborted && raw.cachedExportRaws) {
      const cached = await raw.cachedExportRaws(standard).catch(() => [])
      for (const id of cached) hits.add(id)
    }
  }
  return prioritize(batch, hits, !!raw)
}
