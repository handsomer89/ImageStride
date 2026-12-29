'use strict'

const { randomUUID } = require('node:crypto')
const { isDeepStrictEqual } = require('node:util')
const { assetId, isAssetId, mapAssets, expandTransfer } = require('../asset-fields.mjs')
const { digest } = require('./generated.cjs')
const { ensure } = require('./format.cjs')
const { transaction } = require('./migration.cjs')

// Separate owners and payloads from both the legacy archive and the current
// document. Releasing either must not invalidate a global LUT or preview.
function createPresets(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS global_presets_v1(position INTEGER PRIMARY KEY, content TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS global_assets_v1(id TEXT PRIMARY KEY, payload TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS global_use_v1(
      position INTEGER REFERENCES global_presets_v1 ON DELETE CASCADE,
      asset TEXT REFERENCES global_assets_v1, PRIMARY KEY(asset,position)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS preset_assets_v1 ON global_use_v1(position);
  `)
  const metadata = () => JSON.parse(db.prepare('SELECT settings FROM workspace_v1').get().settings)
  const put = db.prepare(`INSERT INTO global_presets_v1 VALUES(?,?) ON CONFLICT(position)
    DO UPDATE SET content=excluded.content WHERE content<>excluded.content`)
  const add = db.prepare('INSERT OR IGNORE INTO global_assets_v1 VALUES(?,?)')
  const read = db.prepare('SELECT payload FROM global_assets_v1 WHERE id=?')
  const forget = db.prepare('DELETE FROM global_use_v1 WHERE position=?')
  const use = db.prepare('INSERT INTO global_use_v1 VALUES(?,?)')
  function load(known) {
    const { presetCount, ...meta } = metadata()
    if (known === meta.presetRevision) return meta
    const presets = []
    for (const row of db.prepare('SELECT * FROM global_presets_v1 ORDER BY position').iterate()) {
      ensure(row.position === presets.length)
      presets.push(JSON.parse(row.content))
    }
    ensure(presets.length === presetCount)
    const assets = db.prepare('SELECT * FROM global_assets_v1').all().map(({ id, payload }) => {
      ensure(assetId(digest(payload)) === id)
      return [id, payload]
    })
    if (known !== undefined) return { ...meta, presets, presetAssets: assets }
    return { ...meta, presets: expandTransfer({ projects: [], presets, editAssetsV1: assets }).presets }
  }

  function store({ presets, presetEdition, editAssetsV1 }, patch) {
    const supplied = new Map(editAssetsV1)
    ensure(Array.isArray(presets) && supplied.size === (editAssetsV1?.length ?? 0))
    const length = patch?.length ?? presets.length
    ensure(Number.isSafeInteger(length) && length >= 0 && (!patch || patch.positions.length === presets.length))
    db.prepare('DELETE FROM global_presets_v1 WHERE position>=?').run(length)
    for (const [i, preset] of presets.entries()) {
      const position = patch ? patch.positions[i] : i
      ensure(Number.isSafeInteger(position) && position >= 0 && position < length)
      if (patch && i) ensure(position > patch.positions[i - 1])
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
      forget.run(position)
      for (const id of refs) use.run(position, id)
    }
    ensure(!supplied.size && db.prepare('SELECT count(*) n FROM global_presets_v1').get().n === length)
    db.exec('DELETE FROM global_assets_v1 WHERE NOT EXISTS (SELECT 1 FROM global_use_v1 WHERE asset=global_assets_v1.id)')
    const presetRevision = randomUUID()
    db.prepare('UPDATE workspace_v1 SET settings=?').run(JSON.stringify({ presetEdition, presetRevision, presetCount: length }))
    return presetRevision
  }
  // Both the inline workspace and the original catalog are replaced only
  // inside their caller's transaction, after a full round-trip comparison.
  function replace({ presets, presetEdition }) {
    store({ presets, presetEdition })
    ensure(isDeepStrictEqual(load().presets, presets))
  }
  const initial = metadata()
  if (!initial.presetRevision) transaction(db, () => replace(initial))

  function save({ revision, packet, presetRows }) {
    return transaction(db, () => {
      ensure(revision === metadata().presetRevision && presetRows)
      return store(packet, presetRows)
    })
  }
  return { load, replace, save }
}

module.exports = { createPresets }
