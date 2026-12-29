import type { Photo } from '../core/model.ts'
import { previewEdge, type Memory } from '../engine/analysisSize.ts'
import { previewHeadroom } from '../engine/previewMemory.ts'
import { decodeVariant } from '../engine/develop/settings.ts'
import { precisionFallbackReason, precisionRoute } from '../engine/precision/policy.ts'
import { sourceBytes, type ProxyFormat } from './photoSources.ts'

export function previewPrefix(
  photo: Photo | undefined,
  reload: number,
  compact: boolean,
  format: ProxyFormat = 'rgba-unorm8',
  project = '',
  edge = previewEdge(compact),
) {
  return [project, photo?.id, photo?.width, photo?.height, photo?.edit.rotation, photo?.edit.mirror,
    reload, edge, format, ''].join(':')
}

// Resolve the filmstrip's actual ordering at idle time, not on every edit.
// A hidden current item or a stale filter must not read another original.
export function previewNeighbors(
  photos: Photo[],
  visible: string[],
  current: string,
  reload: number,
  compact: boolean,
  project = '',
  edgeFor: (photo: Photo) => number = () => previewEdge(compact),
) {
  const index = visible.indexOf(current)
  if (index < 0) return []
  const candidates = []
  for (const id of [visible[index + 1], visible[index - 1]]) {
    if (!id) continue
    const photo = photos.find((p) => p.id === id)
    if (!photo || photo.sample !== undefined) continue
    const { width, height } = photo
    // Even for a small canvas createImageBitmap can decode the full sensor.
    if (!(width * height <= 25_000_000) || !Number.isFinite(sourceBytes(photo))) continue
    // The precision workspace has its own source. Its ordinary proxy would
    // occupy a cache slot without ever being shown during navigation.
    if (precisionRoute(photo) === 'auto' && !precisionFallbackReason(photo)) continue
    const edge = edgeFor(photo)
    const scale = Math.min(1, edge / Math.max(width, height))
    const bytes = sourceBytes({ width: Math.round(width * scale), height: Math.round(height * scale) })
    const key = previewPrefix(photo, reload, compact, undefined, project, edge) +
      (photo.raw ? decodeVariant(photo.edit.develop) : 0)
    candidates.push({ photo, key, bytes, edge })
    if (compact) break
  }
  return candidates
}

type Neighbor = ReturnType<typeof previewNeighbors>[number]

// The browser decoder, transfer and backing store can overlap even for a
// small working canvas. A skipped read must not discard existing previews.
export function canPreload(memory: Memory, entry?: Neighbor) {
  const cost = entry ? sourceBytes(entry.photo) * 3 + entry.bytes : 0
  return (!entry || memory.ramGiB >= 8) && previewHeadroom(memory, cost) > 0
}

// Only the unedited 8-bit working canvases are charged here. The editor
// already owns the selected canvas. Always allow that one reference.
export function previewCacheBudget(
  memory: Memory | undefined, compact: boolean, economy: boolean, workingBytes = 0, background = false,
) {
  const MiB = 1024 ** 2
  const current = previewEdge(compact) ** 2 * 4
  const ceiling = (economy ? 48 : compact ? 512 : 1024) * MiB
  const allowance = Math.min(ceiling, previewHeadroom(memory, workingBytes) * 0.075)
  const bytes = Math.floor(background ? Math.min(128 * MiB, allowance / 3) : allowance)
  if (bytes <= current) return { bytes: current, limit: 1 }
  // A separate entry bound prevents numerous small images retaining
  // unaccounted canvas and metadata objects.
  const slots = Math.ceil(bytes / ((compact ? 8 : 16) * MiB))
  return { bytes, limit: Math.min(slots, economy ? 3 : compact ? 48 : 64) }
}

export async function preloadNeighbors(
  neighbors: Neighbor[],
  active: () => boolean,
  memory: () => Promise<Memory | undefined>,
  preload: (entry: Neighbor) => Promise<boolean>,
  trim: () => void,
) {
  // The first decode can change the memory available for the second.
  // Even a filtered or already-attempted batch may have warm neighbours
  // from earlier selections. Check the idle reserve without reading a file.
  for (const entry of neighbors.length ? neighbors : [undefined]) {
    if (!active()) return
    const available = await memory()
    if (!available || !active()) return
    if (!canPreload(available)) return trim()
    // A new full decode might be too expensive while the already loaded
    // previews still fit. Do not evict the previous photo on a skipped read.
    if (entry && !canPreload(available, entry)) return
    if (entry && !(await preload(entry))) return
  }
}
