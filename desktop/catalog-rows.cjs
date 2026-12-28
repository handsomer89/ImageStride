'use strict'

const { randomUUID } = require('node:crypto')
const { mapAssets, isAssetId } = require('./asset-fields.mjs')

function check(value) {
  if (!value) throw Error('项目记录不完整或已更改')
}

// v1 is read without mutation. A v2 header has counts, never a stale or
// truncated photos array that an older editor might silently overwrite.
function readCatalog(db) {
  const record = db.prepare('SELECT content FROM catalog WHERE id=1').get()
  if (!record) return
  const { revisionV2, ...metadata } = JSON.parse(record.content)
  if (revisionV2 === undefined) return { library: metadata }
  check(typeof revisionV2 === 'string' && revisionV2 && Array.isArray(metadata.projects))
  const index = new Map()
  const projects = metadata.projects.map(({ count, ...project }) => {
    check(!index.has(project.id) && Number.isSafeInteger(count) && count >= 0)
    const photos = []
    index.set(project.id, { photos, count })
    return { ...project, photos }
  })
  for (const row of db.prepare('SELECT id,project,position,content FROM photo_edits_v2 ORDER BY project,position').iterate()) {
    const entry = index.get(row.project)
    const photo = JSON.parse(row.content)
    check(entry && entry.photos.length === row.position && photo.id === row.id)
    entry.photos.push(photo)
  }
  for (const { photos, count } of index.values()) check(count === photos.length)
  const presets = JSON.parse(db.prepare('SELECT content FROM catalog_presets_v2 WHERE id=1').get().content)
  check(Array.isArray(presets))
  return { library: { ...metadata, projects, presets }, revisionV2 }
}

function createRows(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS photo_edits_v2 (
      id TEXT PRIMARY KEY REFERENCES photos(id) ON DELETE CASCADE,
      project TEXT NOT NULL, position INTEGER NOT NULL, content TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS photo_order_v2 ON photo_edits_v2(project,position);
    CREATE TABLE IF NOT EXISTS catalog_presets_v2 (id INTEGER PRIMARY KEY CHECK(id=1), content TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS asset_use_v2 (
      owner TEXT NOT NULL, asset TEXT NOT NULL, PRIMARY KEY(owner,asset)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS by_asset_v2 ON asset_use_v2(asset);
  `)
  const getHeader = db.prepare('SELECT content FROM catalog WHERE id=1')
  const getPhoto = db.prepare('SELECT content FROM photo_edits_v2 WHERE project=? AND id=?')
  const first = db.prepare('SELECT content FROM photo_edits_v2 WHERE project=? AND position=0')
  const upsert = db.prepare(`INSERT INTO photo_edits_v2 VALUES (?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET project=excluded.project,position=excluded.position,content=excluded.content
    WHERE project<>excluded.project OR position<>excluded.position OR content<>excluded.content`)
  const update = db.prepare('UPDATE photo_edits_v2 SET content=? WHERE project=? AND id=?')
  const own = db.prepare('INSERT OR IGNORE INTO asset_use_v2 VALUES(?,?)')
  const previous = db.prepare('SELECT asset FROM asset_use_v2 WHERE owner=?')
  const forget = db.prepare('DELETE FROM asset_use_v2 WHERE owner=?')
  const discard = db.prepare('DELETE FROM edit_assets WHERE id=? AND NOT EXISTS (SELECT 1 FROM asset_use_v2 WHERE asset=?)')
  const presets = db.prepare(`INSERT INTO catalog_presets_v2 VALUES (1,?)
    ON CONFLICT(id) DO UPDATE SET content=excluded.content WHERE content<>excluded.content`)

  function base(expected) {
    const row = getHeader.get()
    const header = row && JSON.parse(row.content)
    check(header?.revisionV2 === expected)
    return header
  }
  function clear() {
    db.exec('DELETE FROM photo_edits_v2; DELETE FROM catalog_presets_v2; DELETE FROM asset_use_v2;')
  }
  // Keep an inverse index for collection after edits. Resolve and hash actual
  // payloads only in library.persistAssets, within the same transaction.
  function register(owner, photos, presets) {
    mapAssets({projects:[{photos}],presets}, key => {
      if (isAssetId(key)) own.run(owner,key)
      return key
    })
  }
  function store(library, prior) {
    const revisionV2 = randomUUID()
    const obsolete = new Set()
    if (prior) check(prior.projects.length === library.projects.length)
    else {
      db.exec('DELETE FROM asset_use_v2')
      presets.run(JSON.stringify(library.presets))
      register('presets', [], library.presets)
    }
    const ids = new Set()
    const projects = library.projects.map(({ photos, ...project }, index) => {
      check(typeof project.id === 'string' && !ids.has(project.id))
      ids.add(project.id)
      const old = prior?.projects[index]
      if (prior) check(old?.id === project.id)
      const changed = new Set()
      for (const [position,photo] of photos.entries()) {
        check(typeof photo.id === 'string' && !changed.has(photo.id))
        changed.add(photo.id)
        const owner = 'photo:' + photo.id
        const data = JSON.stringify(photo)
        if (prior) {
          check(update.run(data,project.id,photo.id).changes === 1)
          for (const row of previous.all(owner)) obsolete.add(row.asset)
          forget.run(owner)
        } else upsert.run(photo.id,project.id,position,data)
        register(owner,[photo])
      }
      return { ...project, count: old?.count ?? photos.length }
    })
    // A reference can move between two edited photos in one batch.
    for (const key of obsolete) discard.run(key,key)
    const { presets: ignored, ...rest } = library
    return { ...rest, projects, revisionV2 }
  }
  function focus(header) {
    const p = header.projects.find(p => p.id === header.active)
    const row = getPhoto.get(p.id,p.current ?? '') ?? first.get(p.id)
    return {active:header.active, projects:[{...p, photos:row ? [JSON.parse(row.content)] : []}]}
  }
  return { base, store, clear, focus }
}
module.exports = { createRows, readCatalog }
