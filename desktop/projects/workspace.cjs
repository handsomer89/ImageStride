'use strict'

const path = require('node:path')
const fs = require('node:fs')
const { DatabaseSync } = require('node:sqlite')
const { randomUUID } = require('node:crypto')
const { openLibrary } = require('../library.cjs')
const { thumbnailBase } = require('../thumbnail-url.mjs')
const { decode } = require('../thumbnails.cjs')
const { createDestinations } = require('./destinations.cjs')
const { transaction, migrate, releaseArchive } = require('./migration.cjs')
const { ensure, identity, existing, openProject, reserve, copyProject, lock } = require('./format.cjs')

function openWorkspace(layout, raw, compact, startup) {
  const destinations = createDestinations(layout)
  const filename = path.join(layout.profile, 'library.sqlite3')
  const db = new DatabaseSync(filename)
  db.exec(`
    PRAGMA trusted_schema=OFF; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS workspace_v1(id INTEGER PRIMARY KEY CHECK(id=1),
      active TEXT, directory TEXT, archive TEXT, settings TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS project_index_v1(id TEXT PRIMARY KEY, token TEXT UNIQUE NOT NULL,
      file TEXT UNIQUE NOT NULL, name TEXT NOT NULL, count INTEGER NOT NULL, edited INTEGER NOT NULL,
      exported INTEGER NOT NULL, trashed INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS migration_v1(id TEXT PRIMARY KEY, file TEXT, token TEXT, expected TEXT);
  `)
  const state = () => db.prepare('SELECT active,directory,archive FROM workspace_v1').get()
  const entries = () => db.prepare('SELECT * FROM project_index_v1 ORDER BY rowid').all()
  const find = id => db.prepare('SELECT * FROM project_index_v1 WHERE id=?').get(id)
  const settings = () => JSON.parse(db.prepare('SELECT settings FROM workspace_v1').get().settings)
  const store = db.prepare(`INSERT INTO project_index_v1 VALUES(?,?,?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET file=excluded.file, name=excluded.name, count=excluded.count,
    edited=excluded.edited, exported=excluded.exported, trashed=excluded.trashed`)
  function register(row) {
    store.run(row.id, row.token, row.file, row.name, row.count, row.edited ?? 0, row.exported ?? 0, +!!row.trashed)
  }
  const options = { raw, compact, startup, pending: new Map(), samples: new Map() }
  const covers = new Map()
  let current, draft, initial, exporting
  let standby = false
  function legacyLibrary() {
    return openLibrary(filename, raw, compact, startup, options)
  }
  if (!state()) {
    const lib = legacyLibrary()
    const old = lib.db.prepare('SELECT 1 FROM catalog').get()
    if (old) current = lib
    else lib.close()
    db.prepare('INSERT INTO workspace_v1 VALUES(1,NULL,?,?,?)')
      .run(destinations.defaultDirectory(), old ? 'legacy' : null, '{"presets":[]}')
  }
  function info() {
    const { directory, archive } = state()
    return { directory, standby, legacy: archive === 'legacy', archive: !!archive && archive !== 'legacy' }
  }
  function summaries() {
    const urls = new Map(Array.from(covers, ([url, row]) => [row.token, url]))
    covers.clear()
    return entries().filter(row => row.file !== current?.file).map(row => {
      const missing = !fs.existsSync(row.file)
      const cover = !missing && row.count ? urls.get(row.token) ?? thumbnailBase + randomUUID() : undefined
      if (cover) covers.set(cover, row)
      return { id: row.id, name: row.name, current: '', photos: [], trashed: !!row.trashed,
        summary: { count: row.count, edited: row.edited, exported: row.exported, missing, cover } }
    })
  }
  function thumbnail(url) {
    const row = covers.get(url)
    if (!row) return current.thumbnail(url)
    // Read a single visible cover, never the inactive project's edit graph.
    let src
    try {
      src = existing(row.file, true)
      const meta = identity(src)
      ensure(row.token === meta.token)
      const value = src.prepare('SELECT thumbnail FROM photos WHERE id=? AND octet_length(thumbnail)<=1048576')
        .get(meta.current)?.thumbnail
      return decode(value)
    } catch { return undefined }
    finally { src?.close() }
  }
  function pack(packet) {
    if (!packet) return
    const projectFiles = info()
    if (projectFiles.legacy) return { ...packet, projectFiles }
    const active = packet.projects[0]
    const projects = summaries()
    const position = entries().findIndex(row => row.id === active.id)
    projects.splice(position < 0 ? projects.length : position, 0, active)
    return { ...packet, ...settings(), projects, projectFiles }
  }
  function loadTransfer(view) {
    const result = pack(view === 'workspace' && initial ? initial : current.loadTransfer(view))
    initial = undefined
    if (result && !view && current.file) result.revisionV2 = identity(current.db).revision
    return result
  }
  function prepare(file, row) {
    destinations.validate(path.dirname(file))
    const target = openProject(file, options)
    try {
      const meta = identity(target.db)
      ensure(!row || (row.token === meta.token && row.id === meta.id))
      const snapshot = target.loadTransfer('workspace')
      target.masters.check(snapshot)
      return { target, snapshot, meta }
    } catch (error) {
      void target.close()
      throw error
    }
  }
  function start() {
    if (info().legacy) {
      current ??= legacyLibrary()
      return
    }
    const { active } = state()
    const rows = entries().filter(row => !row.trashed)
    for (const row of rows.sort((a, b) => Number(b.id === active) - Number(a.id === active))) {
      try {
        const { target, snapshot } = prepare(row.file, row)
        target.activated()
        initial = snapshot
        current = target
        return
      } catch {} // A damaged or unplugged document must not hide the library.
    }
    current = openLibrary(':memory:', raw, compact, undefined, { ...options, project: true })
    if (entries().length) {
      standby = true
      const id = randomUUID()
      current.save({ active: id, projects: [{ id, name: '新项目', photos: [], current: '' }], presets: [] })
    }
  }
  start()

  async function activate(target, snapshot, globals) {
    const meta = identity(target.db)
    const prev = current
    try {
      const row = find(meta.id)
      if (exporting && exporting.owner !== target)
        ensure(!snapshot.projects[0].photos.some(photo => exporting.photos.has(photo.id)))
      ensure(!row || (row.token === meta.token && (row.file === target.file || !fs.existsSync(row.file))))
      transaction(db, () => {
        register({ ...row, ...meta, file: target.file, trashed: false })
        db.prepare('UPDATE workspace_v1 SET active=?').run(meta.id)
        if (globals) saveSettings(globals)
      })
    } catch (error) {
      if (target !== exporting?.owner) await target.close()
      throw error
    }
    current = target
    target.activated()
    standby = false
    initial = undefined
    if (prev !== exporting?.owner) await Promise.resolve(prev.close()).catch(() => {})
    return pack(snapshot)
  }
  function saveSettings(globals) {
    ensure(Array.isArray(globals.presets))
    const { presets, presetEdition } = globals
    const encoded = JSON.stringify({ presets, presetEdition })
    db.prepare('UPDATE workspace_v1 SET settings=? WHERE settings<>?').run(encoded, encoded)
  }
  async function create(directory, project, globals, packet) {
    const folder = destinations.validate(directory)
    const name = destinations.available(folder, project.name, entries().map(p => p.name))
    const file = destinations.filename(folder, name)
    const rollback = reserve(file)
    let target
    try {
      // Authorization remains with the old session until both commits succeed.
      const pending = new Map(options.pending), samples = new Map(options.samples)
      target = openProject(file, { ...options, pending, samples }, randomUUID())
      const item = { ...project, name }
      const revision = await target.saveDelta({ deltaV2: true, full: true,
        packet: { projects: [item], active: item.id, presets: [], editAssetsV1: packet?.editAssetsV1 } })
      const result = await activate(target, target.loadTransfer('workspace'), globals)
      options.pending = pending
      options.samples = samples
      return packet ? revision : result
    } catch (error) {
      if (current !== target) {
        await target?.close()
        rollback()
      }
      throw error
    }
  }
  async function saveDelta(change) {
    initial = undefined
    const { projectFiles, ...packet } = change.packet
    if (info().legacy) return current.saveDelta({ ...change, packet })
    const item = packet.projects.find(p => p.id === packet.active)
    ensure(item && !item.summary && !item.trashed && change.deltaV2 === true)
    if (!current.file) {
      ensure(!standby)
      ensure(change.full)
      return create(info().directory, item, change.globals, packet)
    }
    const prior = identity(current.db)
    ensure(prior.id === item.id && prior.revision === change.revision)
    if (change.globals) saveSettings(change.globals)
    const revision = await current.saveDelta({ ...change, packet: {
      active: item.id, projects: [item], editAssetsV1: packet.editAssetsV1, presets: [],
    } })
    // The document is authoritative. Updating a stale summary must never
    // turn a successful document commit into a retry against an old revision.
    if (change.full || prior.name !== item.name) {
      try {
        db.prepare('UPDATE project_index_v1 SET name=?,count=? WHERE id=?')
          .run(item.name, change.full ? item.photos.length : prior.count, item.id)
      } catch {}
    }
    return revision
  }

  // Only native picker/drop paths reach these methods. Renderer requests
  // refer to an indexed ID or the pending creation, never a writable path.
  async function scan(paths) {
    const sources = await current.scan(paths)
    for (const source of sources) options.pending.get(source.id).selection = paths
    return sources
  }
  function suggest(id, initialName) {
    const first = id && options.pending.get(id)
    ensure(!id || first?.original)
    draft = destinations.suggest(first?.selection ?? [], first?.original,
      info().directory, entries().map(row => row.name), initialName)
    return draft
  }
  function directory(folder, temporary) {
    const value = destinations.validate(folder)
    if (temporary) draft.directory = value
    else db.prepare('UPDATE workspace_v1 SET directory=?').run(value)
    return value
  }
  async function createDraft(name, photos) {
    ensure(!info().legacy && draft && typeof name === 'string' && name.trim() && Array.isArray(photos))
    const snapshot = await create(draft.directory, { id: randomUUID(), name, photos, current: photos[0]?.id ?? '' })
    draft = undefined
    return snapshot
  }
  async function open(file, expected) {
    ensure(!info().legacy)
    if (current.file && !path.relative(file, current.file)) {
      current.assertCurrent()
      ensure(!expected || expected.id === identity(current.db).id)
      return loadTransfer('workspace')
    }
    if (exporting?.owner.file === file) {
      ensure(!expected || expected.id === exporting.id)
      return activate(exporting.owner, exporting.owner.loadTransfer('workspace'))
    }
    const { target, snapshot } = prepare(file, expected)
    return activate(target, snapshot)
  }
  function update(id, action, value) {
    const row = find(id)
    ensure(row && row.file !== current.file && id !== exporting?.id)
    if (action === 'forget') {
      ensure(row.trashed && !db.prepare('SELECT id FROM migration_v1 WHERE id=?').get(id))
      db.prepare('DELETE FROM project_index_v1 WHERE id=?').run(id)
    } else if (action === 'trash') {
      db.prepare('UPDATE project_index_v1 SET trashed=? WHERE id=?').run(+!!value, id)
    } else if (action === 'rename') {
      ensure(typeof value === 'string' && value.trim() && value.length <= 80)
      const guard = lock(row.file)
      let target
      try {
        target = existing(row.file)
        transaction(target, () => {
          ensure(identity(target).token === row.token)
          const header = JSON.parse(target.prepare('SELECT content FROM catalog').get().content)
          header.projects[0].name = value
          header.revisionV2 = randomUUID()
          target.prepare('UPDATE catalog SET content=? WHERE id=1').run(JSON.stringify(header))
        })
        register({ ...row, name: value })
      } finally {
        target?.close()
        guard.release()
      }
    } else throw Error()
  }
  async function backup(id, file) {
    const row = find(id)
    destinations.validate(path.dirname(file))
    if (row.file === current.file) current.assertCurrent()
    const source = row.file === current.file ? current.db : existing(row.file, true)
    try {
      ensure(identity(source).token === row.token)
      await copyProject(source, file)
    } finally { if (source !== current.db) source.close() }
  }
  async function split(summaries) {
    ensure(info().legacy)
    await migrate({ source: current, index: db, folder: destinations.validate(info().directory),
      destinations, summaries, commit(rows, globals, active) {
        saveSettings(globals)
        for (const row of rows) register(row)
        db.prepare("UPDATE workspace_v1 SET active=?,archive='verified'").run(active)
      } })
    const previous = current
    start()
    await previous.close()
    return loadTransfer('workspace')
  }
  function recordStats(rows) {
    if (!current.file) return
    const { id } = identity(current.db)
    const row = rows?.find(p => p.id === id)
    if (row) db.prepare('UPDATE project_index_v1 SET edited=?,exported=? WHERE id=? AND (edited<>? OR exported<>?)')
      .run(row.edited, row.exported, id, row.edited, row.exported)
  }
  // Keep at most one prior handle, only for a live background job. Its
  // original IDs remain authorized until the last encoder completes.
  async function exportOwner(id, ids) {
    if (id && current.file) {
      ensure(identity(current.db).id === id && !exporting && Array.isArray(ids))
      exporting = { owner: current, id, photos: new Set(ids) }
    } else {
      const previous = exporting
      exporting = undefined
      if (previous && previous.owner !== current) await previous.owner.close()
    }
  }
  function recordExports(id, ids) {
    ensure(exporting?.id === id && exporting.owner !== current)
    const owner = exporting.owner
    owner.assertCurrent()
    const store = owner.db
    const written = transaction(store, () => {
      const get = store.prepare('SELECT content FROM photo_edits_v2 WHERE id=?')
      const put = store.prepare('UPDATE photo_edits_v2 SET content=? WHERE id=?')
      let count = 0
      for (const key of ids) {
        ensure(exporting.photos.has(key))
        const photo = JSON.parse(get.get(key).content)
        if (photo.exported) continue
        put.run(JSON.stringify({ ...photo, exported: true }), key)
        count++
      }
      if (count) store.prepare("UPDATE catalog SET content=json_set(content,'$.revisionV2',?)").run(randomUUID())
      return count
    })
    db.prepare('UPDATE project_index_v1 SET exported=exported+? WHERE id=?').run(written, id)
  }

  const api = {
    exportOwner, recordExports,
    get proposedDirectory() { return draft?.directory },
    find, info, summaries, scan, suggest, directory, createDraft, open, update, backup, split, recordStats,
    release() {
      ensure(info().archive)
      releaseArchive(db, entries(), current, state().archive)
    },
    loadTransfer, thumbnail, saveDelta,
    saveTransfer(packet) {
      if (info().legacy) return current.saveTransfer(packet)
      return saveDelta({ deltaV2: true, full: true, packet, revision: packet.revisionV2, globals: packet })
    },
    get adoptGenerated() { return current.file ? current.generated.adopt : undefined },
    get extensions() { return current.extensions },
    get decoding() { return current.decoding || !!exporting?.owner.decoding },
    async close() {
      try { await exportOwner(); await current.close() } finally { db.close() }
    },
  }
  for (const method of ['read', 'original', 'reveal', 'originalAvailable', 'copy', 'discard', 'rawIndex', 'cameraInfo',
    'readRawLinear', 'captureLinearImport', 'photoInfo', 'relocate', 'storeLayerMaster', 'loadLayerMaster']) {
    api[method] = (...args) => {
      let owner = current
      if (exporting && current !== exporting.owner) {
        if (['read', 'original', 'originalAvailable', 'readRawLinear'].includes(method) &&
            exporting.photos.has(args[0])) owner = exporting.owner
        if (method === 'loadLayerMaster' &&
            !current.db.prepare('SELECT 1 FROM layer_masters_v1 WHERE id=?').get(args[0])) owner = exporting.owner
      }
      if (owner.file && ['storeLayerMaster', 'loadLayerMaster', 'relocate'].includes(method)) owner.assertCurrent()
      return owner[method](...args)
    }
  }
  return api
}

module.exports = { openWorkspace }
