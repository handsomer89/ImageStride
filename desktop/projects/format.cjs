'use strict'

const fs = require('node:fs')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { DatabaseSync, backup } = require('node:sqlite')
const { openLibrary } = require('../library.cjs')
const { readCatalog } = require('../catalog-rows.cjs')
const { localPath } = require('../originals/relocate.cjs')
const { digest, check } = require('./generated.cjs')
const { mapAssets, isAssetId, assetId } = require('../asset-fields.mjs')

const magic = 0x4953504a // ISPJ
function ensure(ok) {
  if (!ok) throw Error('项目文件不完整或已更改')
}

function checkedPath(file) {
  ensure(localPath(file) && path.extname(file).toLowerCase() === '.isproject')
  const info = fs.lstatSync(file, { bigint: true })
  ensure(info.isFile() && info.nlink === 1n && path.relative(file, fs.realpathSync.native(file)) === '')
  return info
}

// Never create a missing project at a stale index path. Reject other SQLite
// documents, newer formats and executable schema objects before any DDL.
function existing(file, readOnly = false) {
  checkedPath(file)
  if (!readOnly) fs.accessSync(file, fs.constants.R_OK | fs.constants.W_OK)
  const db = new DatabaseSync(pathToFileURL(file).href + (readOnly ? '?mode=ro' : '?mode=rw'), { readOnly })
  try {
    db.exec('PRAGMA trusted_schema=OFF')
    ensure(db.prepare('PRAGMA application_id').get().application_id === magic &&
      db.prepare('PRAGMA user_version').get().user_version === 1 &&
      !db.prepare("SELECT 1 FROM sqlite_schema WHERE type IN ('trigger','view') OR sql LIKE 'CREATE VIRTUAL%'").get())
    // Library bootstrap can create missing tables for legacy profiles. Never
    // silently repair a damaged document with empty replacement tables.
    const tables = new Set(db.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all().map(r => r.name))
    for (const name of ['project_identity_v1', 'catalog', 'photos', 'original_samples_v1', 'original_platform_v1',
      'edit_assets', 'photo_edits_v2', 'catalog_presets_v2', 'asset_use_v2', 'layer_masters_v1',
      'original_paths_v1', 'project_png_v1', 'project_generated_v1']) ensure(tables.has(name))
    if (!readOnly) db.exec('BEGIN IMMEDIATE; ROLLBACK')
    return db
  } catch (error) {
    db.close()
    throw error
  }
}

function identity(db) {
  const { token } = db.prepare('SELECT token FROM project_identity_v1 WHERE id=1').get()
  const header = JSON.parse(db.prepare('SELECT content FROM catalog WHERE id=1').get().content)
  const p = header.projects[0]
  ensure(typeof token === 'string' && token.length === 36 && header.projects.length === 1 &&
    p.id === header.active && typeof p.id === 'string' && p.id && typeof p.name === 'string' &&
    typeof header.revisionV2 === 'string' && !p.trashed && !p.summary)
  return { ...p, token, revision: header.revisionV2 }
}

function verify(db) {
  const meta = identity(db)
  ensure(db.prepare('PRAGMA integrity_check(1)').get().integrity_check === 'ok' &&
    !db.prepare('PRAGMA foreign_key_check').get())
  const record = readCatalog(db).library
  ensure(record.presets.length === 0 && db.prepare('SELECT COUNT(*) n FROM photos').get().n === meta.count)
  ensure(!db.prepare('SELECT 1 FROM photos WHERE octet_length(thumbnail) NOT BETWEEN 1 AND 1048576').get())
  const asset = db.prepare('SELECT payload FROM edit_assets WHERE id=?')
  const checked = new Set()
  mapAssets(record, key => {
    if (isAssetId(key) && !checked.has(key)) {
      ensure(assetId(digest(asset.get(key)?.payload)) === key)
      checked.add(key)
    }
    return key
  })
  const master = db.prepare('SELECT * FROM layer_masters_v1 WHERE id=?')
  for (const photo of record.projects[0].photos) {
    for (const image of [photo.edit?.background?.image, ...(photo.edit?.layers ?? [])]) {
      const ref = image?.master
      if (!ref || checked.has(ref.id)) continue
      const row = master.get(ref.id)
      ensure(row?.width === ref.width && row.height === ref.height && digest(row.png) === ref.id)
      checked.add(ref.id)
    }
  }
  ensure(!db.prepare(`SELECT 1 FROM project_png_v1 WHERE digest NOT IN
    (SELECT digest FROM project_generated_v1) LIMIT 1`).get())
  for (const row of db.prepare('SELECT * FROM project_png_v1').iterate()) check(row.png, row.digest)
  return record.projects[0]
}

function reserve(file) {
  ensure(localPath(file) && path.extname(file).toLowerCase() === '.isproject')
  for (const suffix of ['-journal', '-wal', '-shm', '.lock']) ensure(!fs.lstatSync(file + suffix, { throwIfNoEntry: false }))
  const handle = fs.openSync(file, 'wx', 0o600)
  const info = fs.fstatSync(handle, { bigint: true })
  fs.closeSync(handle)
  // Only discard our own failed creation. A remounted volume or replacement
  // file at this name must survive even if the original write failed.
  return () => {
    try {
      const now = checkedPath(file)
      if (now.dev === info.dev && now.ino === info.ino && now.birthtimeNs === info.birthtimeNs)
        fs.unlinkSync(file)
    } catch {}
  }
}

// SQLite owns the advisory lock, including crash recovery. It lives outside
// the document so layer-master workers can still use separate connections.
function lock(file) {
  const info = checkedPath(file)
  const filename = file + '.lock'
  const stamp = fs.lstatSync(filename, { bigint: true, throwIfNoEntry: false }) ?? (() => {
    const fd = fs.openSync(filename, 'wx', 0o600)
    try { return fs.fstatSync(fd, { bigint: true }) } finally { fs.closeSync(fd) }
  })()
  ensure(stamp.isFile() && stamp.nlink === 1n)
  let initialized
  function checkLock() {
    const now = fs.lstatSync(filename, { bigint: true })
    ensure(now.isFile() && now.nlink === 1n && now.dev === stamp.dev &&
      now.ino === stamp.ino && now.birthtimeNs === stamp.birthtimeNs)
    if (initialized) ensure(now.size === initialized.size && now.mtimeNs === initialized.mtimeNs)
    return now
  }
  // A crash can leave the exclusive-create file empty. Let SQLite arbitrate
  // initialization too, retaining its exclusive lock across the first commit.
  // Never truncate or unlink an unrecognized non-empty file.
  if (stamp.size) {
    const reader = new DatabaseSync(pathToFileURL(filename).href + '?immutable=1', { readOnly: true })
    try { ensure(reader.prepare('PRAGMA application_id').get().application_id === magic + 1) }
    finally { reader.close() }
  }
  checkLock()
  const guard = new DatabaseSync(pathToFileURL(filename).href + '?mode=rw')
  try {
    guard.exec('PRAGMA trusted_schema=OFF; PRAGMA journal_mode=MEMORY; PRAGMA locking_mode=EXCLUSIVE; BEGIN EXCLUSIVE')
    if (!checkLock().size) {
      ensure(!stamp.size)
      guard.exec('PRAGMA application_id=' + (magic + 1) + '; COMMIT; BEGIN EXCLUSIVE')
    }
    ensure(guard.prepare('PRAGMA application_id').get().application_id === magic + 1)
    initialized = checkLock()
    assertCurrent()
  } catch (error) {
    guard.close()
    throw error
  }
  function assertCurrent() {
    const now = checkedPath(file)
    ensure(now.dev === info.dev && now.ino === info.ino && now.birthtimeNs === info.birthtimeNs)
    checkLock()
  }
  return {
    assertCurrent,
    release() {
      // Keep the lock through unlink where the OS permits it.
      if (process.platform === 'win32') guard.close()
      try {
        checkLock()
        fs.unlinkSync(filename)
      } catch {}
      if (process.platform !== 'win32') guard.close()
    },
  }
}

function openProject(file, { raw, compact, startup, pending, samples }, createToken) {
  const guard = lock(file)
  let db
  try {
    db = createToken ? new DatabaseSync(file) : existing(file)
    if (createToken) {
      db.exec(`PRAGMA application_id=${magic}; PRAGMA user_version=1;
        CREATE TABLE project_identity_v1(id INTEGER PRIMARY KEY CHECK(id=1), token TEXT NOT NULL);`)
      db.prepare('INSERT INTO project_identity_v1 VALUES(1,?)').run(createToken)
    } else identity(db)
    let active = false
    const lib = openLibrary(file, raw, compact, startup, { db, project: true, pending, samples,
      assertCurrent: guard.assertCurrent, canSweep: () => {
        if (!active) return false
        guard.assertCurrent()
        return true
      } })
    let closing
    return { ...lib, file, assertCurrent: guard.assertCurrent,
      get decoding() { return lib.decoding },
      activated() { active = true },
      close() {
        return closing ??= Promise.resolve().then(() => lib.close()).finally(guard.release)
      },
    }
  } catch (error) {
    db?.close()
    guard.release()
    throw error
  }
}

async function copyProject(source, file) {
  const rollback = reserve(file)
  try {
    const revision = identity(source).revision
    await backup(source, file)
    const db = existing(file)
    try {
      ensure(identity(db).revision === revision)
      require('../originals/portable.cjs').buildOriginalPaths(db, file, source.location())
      verify(db)
    } finally { db.close() }
  } catch (error) {
    rollback()
    throw error
  }
}

module.exports = { ensure, existing, identity, reserve, verify, openProject, copyProject, lock }
