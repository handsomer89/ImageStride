import type { Library, Photo } from '../core/model'
import { validPreview } from '../core/presets/preview.ts'
import {
  assetId,
  expandTransfer,
  isAssetId,
  mapAssets,
  type AssetTransfer,
} from '../../desktop/asset-fields.mjs'

async function reference(payload: string) {
  const bytes = new TextEncoder().encode(payload)
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return assetId(Array.from(new Uint8Array(digest), (n) => n.toString(16).padStart(2, '0')).join(''))
}

// Optional preview pairs can be dropped without losing the recipe itself.
export function validatePreviews(library: Library) {
  for (const preset of library.presets ?? []) {
    if (preset.preview !== undefined && !validPreview(preset.preview)) delete preset.preview
  }
  return library
}

export type ChangePacket = {
  deltaV2: true
  revision?: string
  full: boolean
  presetRows?: { positions: number[]; length: number }
  packet: AssetTransfer
}

// Edits in the queue are immutable. Compare with the last acknowledged
// snapshot, not the previous render (which batching may have skipped).
// Membership/order changes require a complete set for thumbnail ownership,
// orphan collection, redo links and trash. Common edits send only dirty rows.
function changes(previous: Library, next: Library) {
  if (!previous.projects.length && !next.projects.length) {
    const positions: number[] = []
    const removed = previous.presets.filter((preset, i) => preset !== next.presets[i])
    const presets = next.presets.filter((preset, i) => {
      if (preset === previous.presets[i]) return false
      positions.push(i)
      return true
    })
    return { packet: { ...next, presets }, removed: { ...previous, presets: removed },
      presetRows: { positions, length: next.presets.length } }
  }
  if (previous.presets !== next.presets || previous.projects.length !== next.projects.length) return
  const removed: Photo[] = []
  const projects = []
  for (const [index, project] of next.projects.entries()) {
    const before = previous.projects[index]
    if (project.id !== before.id || project.photos.length !== before.photos.length) return
    const photos = []
    if (project.photos !== before.photos) {
      for (let i = 0; i < project.photos.length; ++i) {
        const photo = project.photos[i], old = before.photos[i]
        if (photo === old) continue
        if (photo.id !== old.id) return
        photos.push(photo)
        removed.push(old)
      }
    }
    projects.push({ ...project, photos })
  }
  return { packet: { ...next, projects, presets: [] },
    removed: { ...previous, projects: [{ ...previous.projects[0], photos: removed }], presets: [] } }
}

function countAssets(library: Library, counts: Map<string, number>, amount: number) {
  mapAssets(library, payload => {
    counts.set(payload, (counts.get(payload) ?? 0) + amount)
    return payload
  })
}

// Contents are immutable strings already held by the live editor. Keep a map
// only for the last acknowledged snapshot, never for the entire undo history.
export function createAssetSession(lazyPreviews = false) {
  let committed = new Map<string, string>()
  let savedPhotos = new Set<string>()
  let previous: Library | undefined
  let revision: string | undefined
  const counts = new Map<string, number>()

  function remember(library: Library, live: Map<string, string>) {
    previous = library
    counts.clear()
    if (live.size) countAssets(library, counts, 1)
    committed = live
    savedPhotos = new Set()
    for (const project of library.projects) for (const photo of project.photos) savedPhotos.add(photo.id)
  }
  function restore({ revisionV2, ...packet }: AssetTransfer & { revisionV2?: string }) {
    revision = revisionV2
    const live = new Map<string, string>()
    const library = expandTransfer(packet, live)
    // The preset shelf validates preview pairs when displayed or exported.
    if (!lazyPreviews) validatePreviews(library)
    remember(library, live)
    return library
  }

  // Called inside the save queue. No subsequent edit may reuse a reference
  // until its transaction succeeds. Re-adding a removed asset sends it again.
  async function save(
    library: Library, send: (value: AssetTransfer) => Promise<void>,
    sendDelta?: (change: ChangePacket) => Promise<string>,
  ) {
    const patch = sendDelta && previous && revision ? changes(previous, library) : undefined
    const live = new Map<string, string>()
    const missing = new Set<string>()
    const compact = mapAssets(
      patch?.packet ?? library,
      (payload) => {
        if (isAssetId(payload)) throw Error('编辑数据尚未还原')
        const id = committed.get(payload)
        if (!id) {
          missing.add(payload)
          return payload
        }
        live.set(payload, id)
        return id
      },
      savedPhotos,
    )
    const editAssetsV1: [string, string][] = []
    // Limit transient memory to a single UTF-8 conversion and digest.
    for (const payload of missing) {
      const id = await reference(payload)
      live.set(payload, id)
      editAssetsV1.push([id, payload])
    }
    const manifest = missing.size ? mapAssets(compact, (v) => live.get(v) ?? v) : compact
    const packet = { ...manifest, editAssetsV1 }
    const diff = new Map<string, number>()
    if (patch && (committed.size || live.size)) {
      countAssets(patch.removed, diff, -1)
      countAssets(patch.packet, diff, 1)
    }
    if (sendDelta) revision = await sendDelta({ deltaV2: true, revision, full: !patch, packet, presetRows: patch?.presetRows })
    else {
      await send(packet)
      revision = undefined
    }
    if (!patch) return remember(library, live)
    for (const [payload, delta] of diff) {
      const n = (counts.get(payload) ?? 0) + delta
      if (!n) {
        counts.delete(payload)
        committed.delete(payload)
      } else {
        counts.set(payload, n)
        const key = live.get(payload)
        if (key) committed.set(payload, key)
      }
    }
    previous = library
  }
  return { restore, save }
}
