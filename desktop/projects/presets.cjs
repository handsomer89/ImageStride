'use strict'

const { randomUUID } = require('node:crypto')
const { isDeepStrictEqual } = require('node:util')
const { assetId, isAssetId, mapAssets } = require('../asset-fields.mjs')
const { digest } = require('./generated.cjs')
const { ensure } = require('./format.cjs')
const { transaction } = require('./migration.cjs')

// Separate owners and payloads from both the legacy archive and the current
// document. Releasing either must not invalidate a global LUT or preview.
function createPresets(db) {
  const metadata = () => JSON.parse(db.prepare('SELECT settings FROM workspace_v1').get().settings)
  const initial = metadata()
  // Only a recognized inline library may initialize the asset tables.
  // Do not replace missing tables in an already converted library.
  if (!initial.presetRevision) {
    ensure(Array.isArray(initial.presets))
    db.exec(`
    CREATE TABLE IF NOT EXISTS global_presets_v1(position INTEGER PRIMARY KEY, content TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS global_assets_v1(id TEXT PRIMARY KEY, payload TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS global_use_v1(
      position INTEGER REFERENCES global_presets_v1 ON DELETE CASCADE,
      asset TEXT REFERENCES global_assets_v1, PRIMARY KEY(asset,position)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS preset_assets_v1 ON global_use_v1(position);
    `)
  }
  const put = db.prepare(`INSERT INTO global_presets_v1 VALUES(?,?) ON CONFLICT(position)
    DO UPDATE SET content=excluded.content WHERE content<>excluded.content`)
  const add = db.prepare('INSERT OR IGNORE INTO global_assets_v1 VALUES(?,?)')
  const read = db.prepare('SELECT payload FROM global_assets_v1 WHERE id=?')
  const forget = db.prepare('DELETE FROM global_use_v1 WHERE position=?')
  const use = db.prepare('INSERT INTO global_use_v1 VALUES(?,?)')
  // The renderer edits a dense list. Retain the physical positions of all
  // other rows, including their raw JSON and ownership links, across saves.
  let slots = [], revision, hidden = 0, damaged = false
  function check(preset) {
    const { checkStoredPreset } = process.versions.electron
      ? require('../../dist/windows/modified.cjs') : require('../../src/core/presetFiles.ts')
    checkStoredPreset(preset)
  }
  function load(known, strict = false) {
    const { presetCount, presetEdition, presetRevision } = metadata()
    ensure(typeof presetRevision === 'string' && presetRevision && Number.isSafeInteger(presetCount))
    const meta = { presetEdition, presetRevision }
    if (known === revision && known === presetRevision) return meta
    const presets = [], positions = []
    const assets = new Map(), checked = new Map()
    let count = 0, failed = false
    for (const row of db.prepare('SELECT * FROM global_presets_v1 ORDER BY position').iterate()) {
      count++
      let preset
      try { preset = JSON.parse(row.content) } catch { failed = true; continue }
      if (!preset || !Number.isSafeInteger(row.position)) { failed = true; continue }
      // SQL failures belong to the store. Only malformed values or references
      // are isolated by recipe. Each shared asset is checked once per load.
      const ids = [preset.lut?.data, preset.preview?.before, preset.preview?.after]
      for (const id of ids) {
        if (typeof id !== 'string' || checked.has(id)) continue
        const payload = read.get(id)?.payload
        checked.set(id, typeof payload === 'string' && payload && assetId(digest(payload)) === id ? payload : null)
      }
      let expanded
      try {
        expanded = mapAssets({ projects: [], presets: [preset] }, id => {
          ensure(isAssetId(id) && checked.get(id))
          return checked.get(id)
        }).presets[0]
        check(expanded)
      } catch { failed = true; continue }
      if (preset.preview !== undefined && !expanded.preview) {
        delete preset.preview
        failed = true
      }
      positions.push(row.position)
      presets.push(known === undefined ? expanded : preset)
      if (known !== undefined) mapAssets({ projects: [], presets: [preset] }, id => {
        assets.set(id, checked.get(id))
        return id
      })
    }
    if (strict) ensure(!failed && count === presetCount)
    slots = positions
    hidden = count - positions.length
    damaged = failed || count !== presetCount
    revision = presetRevision
    return { ...meta, presets, ...(known !== undefined && { presetAssets: [...assets] }) }
  }

  function store({ presets, presetEdition, editAssetsV1 }, patch) {
    const supplied = new Map(editAssetsV1)
    ensure(Array.isArray(presets) && supplied.size === (editAssetsV1?.length ?? 0))
    const length = patch?.length ?? presets.length
    ensure(Number.isSafeInteger(length) && length >= 0 && (!patch || patch.positions.length === presets.length))
    const unused = new Set()
    const owned = db.prepare('SELECT asset FROM global_use_v1 WHERE position=?')
    function collect(position) {
      for (const { asset } of owned.all(position)) unused.add(asset)
    }
    const remove = db.prepare('DELETE FROM global_presets_v1 WHERE position=?')
    for (const slot of slots.slice(length)) {
      collect(slot)
      remove.run(slot)
    }
    const positions = slots.slice(0, length)
    if (length > slots.length) {
      ensure(length - slots.length <= presets.length)
      let next = db.prepare('SELECT coalesce(max(position), -1) + 1 n FROM global_presets_v1').get().n
      while (positions.length < length) positions.push(next++)
    }
    for (const [i, preset] of presets.entries()) {
      const index = patch ? patch.positions[i] : i
      ensure(Number.isSafeInteger(index) && index >= 0 && index < length)
      if (patch && i) ensure(index > patch.positions[i - 1])
      const position = positions[index]
      const refs = new Set()
      const body = mapAssets({ projects: [], presets: [preset] }, value => {
        const id = isAssetId(value) ? value : assetId(digest(value))
        if (value !== id) supplied.set(id, value)
        refs.add(id)
        return id
      })
      for (const id of refs) {
        if (!supplied.has(id)) continue
        const payload = supplied.get(id)
        ensure(payload && typeof payload === 'string' && assetId(digest(payload)) === id)
        add.run(id, payload)
        ensure(read.get(id).payload === payload)
        supplied.delete(id)
      }
      if (!put.run(position, JSON.stringify(body.presets[0])).changes) continue
      collect(position)
      forget.run(position)
      for (const id of refs) use.run(position, id)
    }
    ensure(!supplied.size && db.prepare('SELECT count(*) n FROM global_presets_v1').get().n === length + hidden)
    const discard = db.prepare('DELETE FROM global_assets_v1 WHERE id=? AND NOT EXISTS (SELECT 1 FROM global_use_v1 WHERE asset=?)')
    for (const id of unused) discard.run(id, id)
    const presetRevision = randomUUID()
    db.prepare('UPDATE workspace_v1 SET settings=?').run(JSON.stringify({ presetEdition, presetRevision, presetCount: length + hidden }))
    return { positions, presetRevision }
  }
  // Both the inline workspace and the original catalog are replaced only
  // inside their caller's transaction, after a full round-trip comparison.
  function replace({ presets, presetEdition }) {
    if (metadata().presetRevision) load()
    store({ presets, presetEdition })
    ensure(isDeepStrictEqual(load().presets, presets))
  }
  if (!initial.presetRevision) transaction(db, () => {
    ensure(!db.prepare('SELECT 1 FROM global_presets_v1 LIMIT 1').get())
    // Keep malformed inline recipes verbatim in their original positions.
    const presets = []
    for (const [position, preset] of initial.presets.entries()) {
      try { check(preset) } catch {
        put.run(position, JSON.stringify(preset))
        hidden++
        continue
      }
      slots.push(position)
      // The same optional-pair rules apply to incomplete inline previews.
      presets.push(mapAssets({ projects: [], presets: [preset] }, value => {
        ensure(!isAssetId(value))
        return value
      }).presets[0])
    }
    replace({ ...initial, presets })
  })

  function save({ revision: expected, packet, presetRows }) {
    const result = transaction(db, () => {
      ensure(expected === revision && revision === metadata().presetRevision && presetRows)
      return store(packet, presetRows)
    })
    slots = result.positions
    return revision = result.presetRevision
  }
  return { load, replace, save, get damaged() { return damaged } }
}

module.exports = { createPresets }
