import type { Photo } from '../core/model.ts'
import { previewEdge, type Memory } from '../engine/analysisSize.ts'
import { decodeVariant } from '../engine/develop/settings.ts'
import { sourceBytes, type ProxyFormat } from './photoSources.ts'

export function previewPrefix(
  photo: Photo | undefined,
  reload: number,
  compact: boolean,
  format: ProxyFormat = 'rgba-unorm8',
) {
  return [photo?.id, photo?.edit.rotation, photo?.edit.mirror, reload, previewEdge(compact), format, ''].join(':')
}

// Resolve the filmstrip's actual ordering at idle time, not on every edit.
// A hidden current item or a stale filter must not read another original.
export function previewNeighbors(
  photos: Photo[],
  visible: string[],
  current: string,
  reload: number,
  compact: boolean,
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
    const scale = Math.min(1, previewEdge(compact) / Math.max(width, height))
    const bytes = sourceBytes({ width: Math.round(width * scale), height: Math.round(height * scale) })
    const key = previewPrefix(photo, reload, compact) + (photo.raw ? decodeVariant(photo.edit.develop) : 0)
    candidates.push({ photo, key, bytes })
    if (compact) break
  }
  return candidates
}

type Neighbor = ReturnType<typeof previewNeighbors>[number]

// Reserve 4 GiB for the active edit and other apps after allowing for the
// decode, file transfer, an extra full-size buffer and the resulting proxy.
export function canPreload(memory: Memory, entry?: Neighbor) {
  const required = 4 * 1024 ** 3 + (entry ? sourceBytes(entry.photo) * 3 + entry.bytes : 0)
  return memory.ramGiB >= 8 && memory.availableGiB * 1024 ** 3 >= required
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
    if (!canPreload(available, entry)) return trim()
    if (entry && !(await preload(entry))) return
  }
}
