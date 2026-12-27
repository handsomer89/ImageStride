import type { ModelId, ModelInfo } from '../../platform/modelTypes'

// The encoder and decoder are one user-facing action. Keep both files
// individually addressable for checksum inspection, local import and removal.
const target = (id: ModelId): ModelId => (id === 'sam-encoder' ? 'sam-decoder' : id)

export function selectedModels(catalog: ModelInfo[], requested: ModelId[]) {
  const ids = new Set(requested.map(target))
  for (const model of catalog) {
    if (ids.has(model.id)) for (const dependency of model.requires ?? []) ids.add(dependency)
  }
  return catalog.filter((m) => ids.has(m.id))
}

export function toggleModel(catalog: ModelInfo[], requested: ModelId[], id: ModelId) {
  const selected = target(id)
  if (!selectedModels(catalog, requested).some((m) => m.id === selected)) return [...requested, selected]
  return requested.filter((item) => {
    const key = target(item)
    return key !== selected && !catalog.find((m) => m.id === key)?.requires?.includes(selected)
  })
}
