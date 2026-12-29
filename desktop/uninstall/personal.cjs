'use strict'

const fs = require('node:fs')
const { join } = require('node:path')
const { pathToFileURL } = require('node:url')
const { DatabaseSync } = require('node:sqlite')
const { hashFile, token } = require('../generation/weights/files.cjs')
const { ensure, header, discard, discardJSON, inspect, names, remove } = require('./files.cjs')

// Check the live project's schema without recovery, migration, opening its
// originals, or letting SQLite create or modify either journal sidecar.
async function project(profile) {
  const file = join(profile, 'library.sqlite3')
  const main = inspect(file)
  if (!main) return
  const wal = inspect(file + '-wal')
  const shm = inspect(file + '-shm')
  if (wal?.size) {
    const data = header(file + '-wal', 32)
    ensure((data.readUInt32BE() >>> 1) === 0x1bbf8341 && data.readUInt32BE(4) === 3007000)
  }
  if (shm) ensure(shm.size % 32768n === 0n && header(file + '-shm', 4).readUInt32LE() === 3007000)
  ensure(!inspect(file + '-journal'))
  const db = new DatabaseSync(pathToFileURL(file).href + '?immutable=1', { readOnly: true })
  const generated = new Map()
  try {
    db.exec('PRAGMA trusted_schema=OFF')
    const tables = new Set(db.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all().map(row => row.name))
    ensure(['catalog', 'photos', 'edit_assets', 'original_samples_v1'].every(name => tables.has(name)))
    db.prepare('SELECT id, content FROM catalog LIMIT 0')
    db.prepare('SELECT id, payload FROM edit_assets LIMIT 0')
    // The database does not distinguish adopted AI images from imported
    // photos. Require the adoption receipt, the same project entry and
    // exact file bytes. Never follow a location read from a database.
    const records = join(profile, 'generated-receipts')
    const photo = db.prepare('SELECT original FROM photos WHERE id=?')
    for (const name of names(records)) {
      if (!/^ImageStride-\d{4}-\d{2}-\d{2}-[a-f0-9]{8}-[a-f0-9]{3}\.png\.json$/.test(name)) continue
      const receipt = join(records, name)
      const record = inspect(receipt)
      if (!record || record.size > 1024n) continue
      const row = JSON.parse(fs.readFileSync(receipt, 'utf8'))
      if (!/^[a-f0-9-]{36}$/.test(row?.id) || !/^[0-9/]+$/.test(row.stamp) ||
          !/^[a-f0-9]{64}$/.test(row.sha256)) continue
      generated.set(receipt, record)
      const path = join(profile, 'generated', name.slice(0, -5))
      if (wal?.size || photo.get(row.id)?.original !== path) continue
      const info = inspect(path)
      if (!info || token(info) !== row.stamp || info.size > 300n * 1024n ** 2n) continue
      const entry = { path, bytes: Number(info.size), stamp: row.stamp, origin: 'local' }
      if (await hashFile(entry, new AbortController().signal, () => {}) === row.sha256)
        generated.set(path, info)
    }
  } finally {
    db.close()
  }
  remove(file, main)
  if (wal) remove(file + '-wal', wal)
  if (shm) remove(file + '-shm', shm)
  for (const [name, info] of generated) remove(name, info)
}

function preferences(profile, models) {
  discardJSON(join(profile, 'window.json'), row => Number.isInteger(row?.width) &&
    Number.isInteger(row.height) && typeof row.maximized === 'boolean' &&
    ['auto', 'standard', 'compact'].includes(row.memory))
  discardJSON(join(profile, 'generation.json'), row =>
    ['standard', 'turbo4', 'turbo'].includes(row?.variant) && !row.runtime)
  discardJSON(join(profile, 'agreement.json'), row => row?.schema === 1 && row.accepted === true &&
    [row.agreementHash, row.licenseHash].every(key => /^[a-f0-9]{64}$/.test(key)))
  for (const suffix of ['.off', '.on']) discard(join(profile, 'last-raw-v1.cache' + suffix), info => !info.size)
  const selection = join(profile, 'model-selection-seen.txt')
  discard(selection, info => info.size <= 21n && /^\d{15,21}$/.test(fs.readFileSync(selection, 'utf8')))
  // Retain ownership for skipped or disconnected model disks, even if the
  // user also opted to remove personal settings.
  if (models) discardJSON(join(profile, 'model-locations.json'), row =>
    row?.version === 1 && !row.migration && !row.publishing?.length && row.paths?.models && row.paths.diffusion && Array.isArray(row.owned) &&
    row.owned.every(entry => models.has(join(entry.dir, entry.file))))
  const hub = join(profile, 'hub')
  discardJSON(join(hub, 'hub-sources.json'), row => Array.isArray(row?.sources) && !!row.active?.preset)
  const stats = join(hub, 'stats')
  for (const name of names(stats)) {
    const file = join(stats, name)
    if (/^[a-f0-9]{64}\.identity$/.test(name))
      discard(file, info => info.size === 64n && /^[a-f0-9]{64}$/.test(fs.readFileSync(file, 'utf8')))
    if (/^(?:official|[a-f0-9]{16})-(?:preset|workflow)\.json$/.test(name))
      discardJSON(file, data => data?.rows && typeof data.rows === 'object')
  }
}

// Ask Chromium to forget just the editor origin. Do not remove browser
// directories. Refuse to operate on redirected or unfamiliar backing stores.
async function webStorage(profile, session) {
  inspect(join(profile, 'Local Storage'), true)
  inspect(join(profile, 'IndexedDB'), true)
  let active = false
  for (const dir of ['Local Storage/leveldb', 'IndexedDB/stride_editor_0.indexeddb.leveldb']) {
    const folder = join(profile, dir)
    const files = names(folder)
    if (!files.length) continue
    for (const name of files) {
      ensure(/^(?:CURRENT|LOG(?:\.old)?|LOCK|MANIFEST-\d+|\d+\.(?:ldb|log|sst))$/.test(name))
      ensure(inspect(join(folder, name)))
    }
    const current = header(join(folder, 'CURRENT'), 64).toString()
    ensure(/^MANIFEST-\d+\n$/.test(current) && files.includes(current.trim()))
    active = true
  }
  ensure(!inspect(join(profile, 'IndexedDB', 'stride_editor_0.indexeddb.blob'), true))
  if (active) await session.defaultSession.clearStorageData({ origin: 'stride://editor', storages: ['localstorage', 'indexdb'] })
}

module.exports = { project, preferences, webStorage }
