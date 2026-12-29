'use strict'

const fs = require('node:fs')
const path = require('node:path')
const { randomUUID, createHash } = require('node:crypto')
const { readCatalog, createRows } = require('../catalog-rows.cjs')
const { mapAssets, isAssetId, assetId, expandTransfer } = require('../asset-fields.mjs')
const { legacyPNG, digest } = require('./generated.cjs')
const { ensure, existing, identity, reserve, verify, openProject, lock } = require('./format.cjs')

function transaction(db, work) {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = work()
    db.exec('COMMIT')
    return result
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK')
    throw error
  }
}

function settings(db, library) {
  const { active, projects, ...personal } = library
  const lookup = db.prepare('SELECT payload FROM edit_assets WHERE id=?')
  const assets = new Map()
  const body = { ...personal, projects: [] }
  mapAssets(body, key => {
    if (isAssetId(key)) assets.set(key, null)
    return key
  })
  // Validate outside the optional-preview visitor: an archive migration
  // cannot silently drop an unreadable preview that is still referenced.
  for (const key of assets.keys()) {
    const value = lookup.get(key)?.payload
    ensure(assetId(digest(value)) === key)
    assets.set(key, value)
  }
  const { projects: ignored, ...result } = expandTransfer({ ...body, editAssetsV1: [...assets] })
  return result
}

function single(project) {
  const { trashed, photos, ...item } = project
  return { projects: [{ ...item, photos }], active: item.id, presets: [] }
}

// A source and target manifest must agree down to photo order, paths,
// sample records, thumbnail bytes and the set of referenced image digests.
// Hash or copy one image at a time, without decoding the originals.
function fingerprint(db, project, profile) {
  const sum = createHash('sha256')
  const source = createHash('sha256')
  const content = createHash('sha256')
  const manifest = JSON.stringify(single(project))
  for (const hash of [sum, source, content]) hash.update(manifest).update('\n')
  const get = db.prepare(`SELECT original,thumbnail,size,digest,platform FROM photos
    LEFT JOIN original_samples_v1 USING(id) LEFT JOIN original_platform_v1 USING(id) WHERE id=?`)
  const generated = profile === undefined && db.prepare('SELECT digest FROM project_generated_v1 WHERE id=?')
  for (const { id } of project.photos) {
    const row = get.get(id)
    ensure(row?.thumbnail)
    const entry = JSON.stringify(row)
    sum.update(entry).update('\n')
    source.update(entry).update('\n')
    let png
    if (profile) {
      const bytes = legacyPNG(profile, row.original, row.digest && row)
      png = bytes && digest(bytes)
    } else if (generated) png = generated.get(id)?.digest
    sum.update(png ?? '-').update('\n')
    // Manual relocation may change path and enroll an old photo without
    // changing the editing revision. Its thumbnail and artwork must survive.
    content.update(row.thumbnail).update('\n').update(png ?? '-').update('\n')
  }
  return { full: sum.digest('hex'), source: source.digest('hex'), content: content.digest('hex') }
}

function copyRows(source, target, project, profile) {
  const db = target.db
  const library = single(project)
  const rows = createRows(db)
  const photo = source.db.prepare('SELECT original,thumbnail FROM photos WHERE id=?')
  const insert = db.prepare('INSERT INTO photos VALUES(?,?,?)')
  const sample = source.db.prepare('SELECT size,digest FROM original_samples_v1 WHERE id=?')
  const record = db.prepare('INSERT INTO original_samples_v1 VALUES(?,?,?)')
  const platform = source.db.prepare('SELECT platform FROM original_platform_v1 WHERE id=?')
  const mark = db.prepare('INSERT INTO original_platform_v1 VALUES(?,?)')
  const get = source.db.prepare('SELECT payload FROM edit_assets WHERE id=?')
  const put = db.prepare('INSERT INTO edit_assets VALUES(?,?)')
  const master = source.db.prepare('SELECT * FROM layer_masters_v1 WHERE id=?')
  const add = db.prepare('INSERT INTO layer_masters_v1 VALUES(?,?,?,?)')
  const assets = new Set()
  transaction(db, () => {
    for (const { id } of project.photos) {
      const row = photo.get(id)
      insert.run(id, row.original, row.thumbnail)
      const info = sample.get(id)
      if (info) record.run(id, info.size, info.digest)
      const os = platform.get(id)
      if (os) mark.run(id, os.platform)
      const png = legacyPNG(profile, row.original, info)
      if (png) target.generated.store(id, png)
    }
    mapAssets(library, key => {
      if (isAssetId(key) && !assets.has(key)) {
        const value = get.get(key)?.payload
        ensure(assetId(digest(value)) === key)
        put.run(key, value)
        assets.add(key)
      }
      return key
    })
    for (const id of source.masters.check(library).keys()) {
      const row = master.get(id)
      ensure(digest(row.png) === id)
      add.run(id, row.width, row.height, row.png)
    }
    target.masters.check(library)
    require('../originals/portable.cjs').buildOriginalPaths(db, target.file)
    db.prepare('INSERT INTO catalog VALUES(1,?)').run(JSON.stringify(rows.store(library)))
  })
}

function stamp(file) {
  const stat = fs.lstatSync(file, { bigint: true })
  ensure(stat.isFile() && stat.nlink === 1n)
  return [stat.dev, stat.ino, stat.birthtimeNs, stat.ctimeNs, stat.mtimeNs, stat.size].join('/')
}

// Replacing the plan and retaining its previous receipt are one index commit.
// Receipts outlive archive release. Only a stamped, verified output can be removed.
function retire(index, id) {
  index.prepare('INSERT INTO migration_copies_v1 SELECT * FROM migration_v1 WHERE id=?').run(id)
  index.prepare('DELETE FROM migration_v1 WHERE id=?').run(id)
}

function checkCopy(index, token, remove = false) {
  let guard, db
  try {
    const row = index.prepare('SELECT * FROM migration_copies_v1 WHERE token=?').get(token)
    const expected = JSON.parse(row.expected)
    const latest = index.prepare('SELECT * FROM project_index_v1 WHERE id=?').get(row.id)
    ensure(latest && latest.token !== token && latest.file !== row.file && stamp(row.file) === expected.stamp)
    db = existing(latest.file, true)
    ensure(identity(db).token === latest.token && verify(db).id === row.id)
    db.close()
    db = undefined
    for (const suffix of ['.lock', '-journal', '-wal', '-shm'])
      ensure(!fs.lstatSync(row.file + suffix, { throwIfNoEntry: false }))
    guard = lock(row.file)
    db = existing(row.file)
    db.exec('BEGIN EXCLUSIVE')
    const meta = identity(db)
    ensure(meta.id === row.id && meta.token === token && meta.revision === expected.revision &&
      fingerprint(db, verify(db)).full === expected.full)
    db.close()
    db = undefined
    guard.assertCurrent()
    ensure(stamp(row.file) === expected.stamp)
    if (remove) {
      fs.unlinkSync(row.file)
      index.prepare('DELETE FROM migration_copies_v1 WHERE token=?').run(token)
    }
    return true
  } catch { return false }
  finally { db?.close(); guard?.release() }
}

async function migrate({ source, index, folder, destinations, progress, commit }) {
  const profile = path.dirname(index.location())
  const header = index.prepare('SELECT content FROM catalog WHERE id=1')
  const before = header.get().content
  const headerDigest = digest(before)
  const total = index.prepare("SELECT json_array_length(content,'$.projects') n FROM catalog WHERE id=1").get().n
  ensure(Number.isInteger(total))
  if (total) progress?.(0, total)
  const changes = index.prepare('PRAGMA data_version')
  const version = changes.get().data_version
  const { library } = readCatalog(source.db)
  const globals = settings(source.db, library)
  const projects = []
  const ids = new Set()
  for (const project of library.projects) {
    ensure(!ids.has(project.id))
    ids.add(project.id)
    const expected = fingerprint(source.db, project, profile)
    let plan = index.prepare('SELECT * FROM migration_v1 WHERE id=?').get(project.id)
    // A prior attempt may have committed the document but not the index.
    // Only reuse an independently verified, unchanged file from that attempt.
    let verified = false
    if (plan && fs.existsSync(plan.file)) {
      let db
      try {
        // Earlier versions only persisted the content hash before index publication.
        if (plan.expected !== expected.full) {
          const saved = JSON.parse(plan.expected)
          ensure(saved.full === expected.full && stamp(plan.file) === saved.stamp)
        }
        ensure(!fs.lstatSync(plan.file + '.lock', { throwIfNoEntry: false }))
        db = existing(plan.file, true)
        const meta = identity(db)
        verified = meta.token === plan.token && expected.full === fingerprint(db, verify(db)).full
        expected.revision = meta.revision
      } catch {} // Preserve an incomplete or damaged file. Allocate another name.
      finally { db?.close() }
    }
    if (!verified) {
      const name = destinations.available(folder, project.name)
      plan = { file: destinations.filename(folder, name), token: randomUUID() }
      transaction(index, () => {
        retire(index, project.id)
        index.prepare('INSERT INTO migration_v1 VALUES(?,?,?,?)')
          .run(project.id, plan.file, plan.token, expected.full)
      })
      let rollback
      try {
        rollback = reserve(plan.file)
        const target = openProject(plan.file, { raw: { rawExtensions: [] } }, plan.token)
        try {
          copyRows(source, target, project, profile)
          ensure(fingerprint(target.db, verify(target.db)).full === expected.full)
          expected.revision = identity(target.db).revision
        } finally { await target.close() }
      } catch (error) {
        rollback?.()
        if (!rollback || !fs.lstatSync(plan.file, { throwIfNoEntry: false }))
          index.prepare('DELETE FROM migration_v1 WHERE token=?').run(plan.token)
        throw error
      }
    }
    const { edited, exported } = require('./stats.cjs').count(project.photos)
    const signature = stamp(plan.file)
    if (!verified) index.prepare('UPDATE migration_v1 SET expected=? WHERE token=?')
      .run(JSON.stringify({ full: expected.full, revision: expected.revision, stamp: signature }), plan.token)
    projects.push({ ...plan, signature, expected, edited, exported, id: project.id,
      name: project.name, count: project.photos.length, trashed: !!project.trashed })
    progress?.(projects.length, total)
    await new Promise(resolve => setImmediate(resolve))
  }
  transaction(index, () => {
    ensure(before === header.get().content && changes.get().data_version === version)
    for (const { id } of index.prepare('SELECT id FROM migration_v1').all())
      if (!ids.has(id)) retire(index, id)
    const save = index.prepare('UPDATE migration_v1 SET expected=? WHERE id=?')
    for (const row of projects) {
      ensure(stamp(row.file) === row.signature)
      save.run(JSON.stringify({ ...row.expected, header: headerDigest }), row.id)
    }
    commit(projects, globals, library.active)
  })
}

// Keep the old tables intact until a separate, confirmed operation. SQLite
// rolls back the entire deletion on I/O failure. A failed VACUUM is retryable.
function releaseArchive(index, rows, current, state) {
  if (state !== 'compact') transaction(index, () => {
    current?.assertCurrent?.()
    const originals = readCatalog(index).library.projects
    const header = digest(index.prepare('SELECT content FROM catalog WHERE id=1').get().content)
    ensure(originals.length)
    for (const original of originals) {
      const { id } = original
      const row = rows.find(entry => entry.id === id)
      const plan = index.prepare('SELECT token,expected FROM migration_v1 WHERE id=?').get(id)
      ensure(row && plan?.token === row.token)
      const expected = JSON.parse(plan.expected)
      // A downgrade may have edited the old catalog after the split.
      ensure(header === expected.header && fingerprint(index, original, null).source === expected.source)
      const db = row.file === current?.file ? current.db : existing(row.file, true)
      try {
        const meta = identity(db)
        const project = verify(db)
        ensure(meta.token === row.token && project.id === id)
        if (expected.revision === meta.revision)
          ensure(fingerprint(db, project).content === expected.content)
      } finally {
        if (db !== current?.db) db.close()
      }
    }
    index.exec(`
      DELETE FROM catalog; DELETE FROM catalog_presets_v2; DELETE FROM asset_use_v2;
      DELETE FROM photos; DELETE FROM edit_assets; DELETE FROM layer_masters_v1;
      DELETE FROM migration_v1; UPDATE workspace_v1 SET archive='compact';
    `)
  })
  index.exec("PRAGMA wal_checkpoint(TRUNCATE); VACUUM; PRAGMA wal_checkpoint(TRUNCATE); UPDATE workspace_v1 SET archive=NULL")
}

module.exports = { transaction, migrate, releaseArchive, checkCopy }
