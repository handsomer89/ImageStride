// Only these fields contain immutable, self-contained edit data. Never walk
// arbitrary strings (e.g. a photo name, caption or layer text).
const prefix = '@imagestride:edit:1:'
export function assetId(digest) {
  return prefix + digest
}
export function isAssetId(value) {
  if (!value.startsWith(prefix)) return false
  if (!/^[a-f0-9]{64}$/.test(value.slice(prefix.length))) throw Error('编辑数据引用格式无效')
  return true
}

function replace(object, field, visit) {
  const value = object?.[field]
  if (typeof value !== 'string' || !value) return object
  const updated = visit(value)
  return updated === value ? object : { ...object, [field]: updated }
}

function mapEdit(edit, visit) {
  if (!edit) return edit
  const raster = (map) => replace(map, 'payload', visit)
  const result = { ...edit }
  if (edit.layers)
    result.layers = edit.layers.map((layer) =>
      layer.kind === 'image' ? replace(layer, 'src', visit) : layer,
    )
  if (edit.lut) result.lut = replace(edit.lut, 'data', visit)
  if (edit.semantic) {
    const area = { ...edit.semantic, map: raster(edit.semantic.map) }
    if (area.layers) area.layers = area.layers.map((l) => (l.custom ? { ...l, custom: raster(l.custom) } : l))
    result.semantic = area
  }
  if (edit.background?.matte)
    result.background = {
      ...edit.background,
      matte: raster(edit.background.matte),
      ...(edit.background.image ? { image: raster(edit.background.image) } : {}),
    }
  for (const [name, fields] of [
    ['lighting', ['depth', 'matte']],
    ['lens', ['depth', 'matte', 'paint']],
    ['guard', ['matte', 'freeze']],
    ['garment', ['map', 'custom']],
  ]) {
    const group = edit[name]
    if (!group) continue
    result[name] = { ...group }
    for (const key of fields) if (group[key]) result[name][key] = raster(group[key])
  }
  for (const field of ['repair', 'complexion']) {
    const effect = edit[field]
    if (!effect?.patches) continue
    result[field] = {
      ...effect,
      patches: effect.patches.map((p) => ({ ...p, map: raster(p.map) })),
    }
  }
  return result
}

function mapPreset(preset, visit) {
  const result = preset.lut ? { ...preset, lut: replace(preset.lut, 'data', visit) } : preset
  if (result.preview === undefined) return result
  const { preview, ...settings } = result
  const { before, after } = preview ?? {}
  if (typeof before !== 'string' || typeof after !== 'string' || !before || !after) return settings
  // Shared thumbnails use the same content-addressed cache as LUTs. A
  // missing thumbnail must never strand the preset or the entire catalog.
  try {
    return { ...settings, preview: { before: visit(before), after: visit(after) } }
  } catch {
    return settings
  }
}

export function mapAssets(library, visit, savedPhotos) {
  const projects = library.projects.map((project) => ({
    ...project,
    photos: project.photos.map((photo) => {
      const next = { ...photo }
      if (photo.edit) next.edit = mapEdit(photo.edit, visit)
      if (savedPhotos?.has(photo.id)) next.thumb = ''
      return next
    }),
  }))
  const result = { ...library, projects }
  if (library.presets) result.presets = library.presets.map((p) => mapPreset(p, visit))
  return result
}

// The transport-only array is never stored inside catalog.content. Inline
// payloads from older projects remain inline until a successful save.
export function expandTransfer(packet, committed) {
  const { editAssetsV1, ...body } = packet
  const values = new Map(editAssetsV1)
  return mapAssets(body, (value) => {
    if (!isAssetId(value)) return value
    const payload = values.get(value)
    if (!payload) throw Error('项目中的编辑数据不完整')
    committed?.set(payload, value)
    return payload
  })
}
