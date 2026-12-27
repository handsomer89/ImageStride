import type { Library } from '../core/model'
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

// Contents are immutable strings already held by the live editor. Keep a map
// only for the last acknowledged snapshot, never for the entire undo history.
export function createAssetSession() {
  let committed = new Map<string, string>()
  let savedPhotos = new Set<string>()

  function remember(library: Library, live: Map<string, string>) {
    committed = live
    savedPhotos = new Set()
    for (const project of library.projects) for (const photo of project.photos) savedPhotos.add(photo.id)
  }
  function restore(packet: AssetTransfer) {
    const live = new Map<string, string>()
    const library = validatePreviews(expandTransfer(packet, live))
    remember(library, live)
    return library
  }

  // Called inside the save queue. No subsequent edit may reuse a reference
  // until its transaction succeeds. Re-adding a removed asset sends it again.
  async function save(library: Library, send: (value: AssetTransfer) => Promise<void>) {
    const live = new Map<string, string>()
    const missing = new Set<string>()
    const compact = mapAssets(
      library,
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
    await send({ ...manifest, editAssetsV1 })
    remember(library, live)
  }
  return { restore, save }
}
