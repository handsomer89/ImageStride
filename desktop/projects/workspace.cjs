'use strict'

const path = require('node:path')
const fs = require('node:fs')
const { DatabaseSync } = require('node:sqlite')
const { randomUUID } = require('node:crypto')
const { openLibrary, rawCacheLimit } = require('../library.cjs')
const { thumbnailBase } = require('../thumbnail-url.mjs')
const { decode } = require('../thumbnails.cjs')
const { createDestinations } = require('./destinations.cjs')
const { transaction, migrate, releaseArchive, checkCopy } = require('./migration.cjs')
const { ensure, identity, existing, openProject, reserve, copyProject, lock } = require('./format.cjs')

function openWorkspace(layout, raw, compact, startup) {
  const filename = path.join(layout.profile, 'library.sqlite3')
  let db
  try {
    const file = fs.lstatSync(filename, { throwIfNoEntry: false })
    ensure(!file || (file.isFile() && file.size))
    db = new DatabaseSync(filename)
    if (file) {
      const tables = new Set(db.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all().map(r => r.name))
      ensure(tables.has('catalog') && tables.has('workspace_v1') === tables.has('project_index_v1'))
      if (tables.has('workspace_v1')) ensure(db.prepare('SELECT 1 FROM workspace_v1 WHERE id=1').get())
    }
    return workspace(db, filename, layout, raw, compact, startup)
  } catch {
    db?.close()
    // Project files remain writable even when the profile cannot be read.
    // Never rebuild or replace the damaged index, even on a successful edit.
    return workspace(new DatabaseSync(':memory:'), ':memory:', layout, raw, compact, startup)
  }
}

function workspace(db, filename, layout, raw, compact, startup) {
  const temporary = filename === ':memory:'
  const destinations = createDestinations(layout)
  db.exec(`
    PRAGMA trusted_schema=OFF; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS workspace_v1(id INTEGER PRIMARY KEY CHECK(id=1),
      active TEXT, directory TEXT, archive TEXT, settings TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS project_index_v1(id TEXT PRIMARY KEY, token TEXT UNIQUE NOT NULL,
      file TEXT UNIQUE NOT NULL, name TEXT NOT NULL, count INTEGER NOT NULL, edited INTEGER NOT NULL,
      exported INTEGER NOT NULL, trashed INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS pending_stats_v1(id TEXT PRIMARY KEY REFERENCES project_index_v1 ON DELETE CASCADE,
      revision TEXT, name TEXT, count INTEGER, edited INTEGER, exported INTEGER);
    CREATE TABLE IF NOT EXISTS migration_copies_v1(id TEXT, file TEXT, token TEXT PRIMARY KEY, expected TEXT);
    CREATE TABLE IF NOT EXISTS migration_v1(id TEXT PRIMARY KEY, file TEXT, token TEXT, expected TEXT);
  `)
  const state = () => db.prepare('SELECT active,directory,archive FROM workspace_v1').get()
  const entries = () => db.prepare('SELECT * FROM project_index_v1 ORDER BY rowid').all()
  const find = id => db.prepare('SELECT * FROM project_index_v1 WHERE id=?').get(id)
  const store = db.prepare(`INSERT INTO project_index_v1 VALUES(?,?,?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET file=excluded.file, name=excluded.name, count=excluded.count,
    edited=excluded.edited, exported=excluded.exported, trashed=excluded.trashed`)
  function register(row) {
    store.run(row.id, row.token, row.file, row.name, row.count, row.edited ?? 0, row.exported ?? 0, +!!row.trashed)
  }
  // Two SQLite files cannot share a durable commit in WAL mode. Only when
  // the totals change, stage the intended summary. Interrupted commits need
  // one header check, never a scan of edits, assets or originals.
  const clearStats = db.prepare('DELETE FROM pending_stats_v1 WHERE id=?')
  function finishStats(id, committed) {
    transaction(db, () => {
      if (committed) db.prepare(`UPDATE project_index_v1 SET (name,count,edited,exported)=
        (SELECT name,count,edited,exported FROM pending_stats_v1 WHERE id=?) WHERE id=?`).run(id, id)
      clearStats.run(id)
    })
  }
  function reconcile(id, meta) {
    const pending = db.prepare('SELECT revision FROM pending_stats_v1 WHERE id=?').get(id)
    if (pending) finishStats(id, meta.revision !== pending.revision)
  }
  for (const row of db.prepare('SELECT * FROM pending_stats_v1 JOIN project_index_v1 USING(id)').all()) {
    let document
    try {
      document = existing(row.file, true)
      const meta = identity(document)
      if (meta.token === row.token && meta.id === row.id) reconcile(meta.id, meta)
    } catch {} // Offline or busy. Opening the project also repairs the summary.
    finally { document?.close() }
  }
  function stageStats(prior, name, size, { edited, exported }) {
    if (size === undefined && name === prior.name && !edited && !exported) return
    reconcile(prior.id, prior)
    const row = find(prior.id)
    if (size === undefined) {
      edited += row.edited
      exported += row.exported
    }
    const count = size ?? prior.count
    if (name === row.name && count === row.count && edited === row.edited && exported === row.exported) return
    db.prepare('INSERT INTO pending_stats_v1 VALUES(?,?,?,?,?,?)')
      .run(row.id, prior.revision, name, count, edited, exported)
    return committed => {
      try { finishStats(row.id, committed) } catch {} // Retry only the index, never the document commit.
    }
  }
  const options = { raw, compact, startup, pending: new Map(), samples: new Map() }
  const covers = new Map()
  let current, draft, exporting
  let rawBudget = rawCacheLimit(compact)
  function resizeRawCache(bytes = rawBudget) {
    if (!Number.isSafeInteger(bytes) || bytes < 0) return
    rawBudget = Math.min(bytes, rawCacheLimit(compact))
    // A previous project kept open by a background export shares the cap.
    const other = exporting && exporting.owner !== current
    const share = other ? Math.floor(rawBudget / 2) : 0
    if (other) exporting.owner.resizeRawCache(share)
    current.resizeRawCache(rawBudget - share)
  }
  let standby = true
  function legacyLibrary() {
    return openLibrary(filename, raw, compact, startup, { ...options, canSweep: () => false })
  }
  if (!state()) {
    const catalog = db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='catalog'").get()
    const old = catalog && db.prepare(`SELECT 1 FROM catalog WHERE CASE WHEN json_valid(content)
      THEN json_array_length(content,'$.projects') IS NOT 0 OR json_array_length(content,'$.presets')>0
        OR json_type(content,'$.revisionV2') IS NOT NULL ELSE 1 END`).get()
    // Keep the profile schema recognizable to previous installers. Never run
    // the legacy editor's master sweep against an existing catalog on startup.
    if (!catalog && !temporary) openLibrary(filename, raw, compact).close()
    const directory = old ? destinations.migrationDirectory() : destinations.defaultDirectory()
    if (old) {
      try { destinations.validate(directory, true) } catch {} // Report the actual target at migration.
    }
    db.prepare('INSERT INTO workspace_v1 VALUES(1,NULL,?,?,?)')
      .run(directory, old ? 'legacy' : null, '{"presets":[]}')
  }
  let presets
  if (!temporary) {
    try { presets = require('./presets.cjs').createPresets(db) } catch {} // Never replace an unreadable shelf.
  }
  function globalPresets(known) {
    if (presets) {
      try { return presets.load(known) } catch { presets = undefined }
    }
    return { presets: [] }
  }
  const pendingMigration = archive => archive === 'legacy' || archive === 'retry'
  function info() {
    const { directory, archive, active } = state()
    const presetStatus = !presets ? 'unavailable' : presets.damaged ? 'partial' : undefined
    return { directory, standby, presetStatus, temporary, last: standby ? active : undefined,
      migrationCopies: !pendingMigration(archive) && !!db.prepare('SELECT 1 FROM migration_copies_v1 LIMIT 1').get(),
      legacy: pendingMigration(archive) && !current?.file, archive: !!archive && !pendingMigration(archive) }
  }
  // A legacy header already contains the project names, ordering and counts.
  // For v1, extract just those fields in SQLite instead of materializing edits.
  function legacyRows() {
    // A malformed legacy header must not prevent opening healthy files.
    if (!db.prepare('SELECT json_valid(content) ok FROM catalog WHERE id=1').get()?.ok) return []
    return db.prepare(`SELECT
      json_extract(value,'$.id') id, json_extract(value,'$.name') name,
      json_extract(value,'$.current') current, json_extract(value,'$.trashed') trashed,
      coalesce(json_extract(value,'$.count'),json_array_length(value,'$.photos')) count
      FROM catalog, json_each(catalog.content,'$.projects') WHERE catalog.id=1`).all()
  }
  function summaries() {
    const urls = new Map(Array.from(covers, ([url, row]) => [row.token, url]))
    covers.clear()
    const rows = entries().filter(row => row.file !== current.file)
    if (info().legacy && standby) rows.unshift(...legacyRows().map(row => ({ ...row, token: 'legacy:' + row.id, legacy: true })))
    return rows.map(row => {
      const missing = !row.legacy && !fs.existsSync(row.file)
      const cover = !missing && row.count ? urls.get(row.token) ?? thumbnailBase + randomUUID() : undefined
      if (cover) covers.set(cover, row)
      return { id: row.id, name: row.name, current: '', photos: [], trashed: !!row.trashed,
        summary: { count: row.count, edited: row.edited ?? 0, exported: row.exported ?? 0, missing, cover, legacy: row.legacy } }
    })
  }
  function thumbnail(url) {
    const row = covers.get(url)
    if (!row) return current.thumbnail(url)
    // Read a single visible cover, never the inactive project's edit graph.
    let src
    try {
      if (!row.legacy) src = existing(row.file, true)
      const meta = src ? identity(src) : row
      ensure(row.token === meta.token)
      const value = (src ?? db).prepare('SELECT thumbnail FROM photos WHERE id=? AND octet_length(thumbnail)<=1048576')
        .get(meta.current)?.thumbnail
      return decode(value)
    } catch { return undefined }
    finally { src?.close() }
  }
  function pack(packet, known) {
    if (!packet) return
    const globals = current.file && globalPresets(known)
    const projectFiles = info()
    if (projectFiles.legacy) return { ...packet, projectFiles }
    const active = packet.projects[0]
    const projects = summaries()
    const position = entries().findIndex(row => row.id === active.id)
    projects.splice(position < 0 ? projects.length : position, 0, active)
    return { ...packet, ...globals, projects, projectFiles }
  }
  function loadTransfer(view, known) {
    if (standby) return { active: '', projects: summaries(), presets: [], projectFiles: info() }
    const result = pack(current.loadTransfer(view), known)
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
  // Scanning an explicit import needs a pending-source registry, never the
  // last project, its RAW startup cache or a writable document on disk.
  function idleLibrary() {
    return openLibrary(':memory:', raw, compact, undefined, { ...options, project: true })
  }
  current = idleLibrary()

  async function openLegacy(id) {
    ensure(standby && info().legacy && legacyRows().some(p => p.id === id && !p.trashed))
    const target = legacyLibrary()
    let snapshot
    try {
      snapshot = target.loadTransfer('workspace')
      snapshot.active = id
    } catch (error) {
      await target.close()
      throw error
    }
    await current.close()
    current = target
    resizeRawCache()
    standby = false
    return pack(snapshot)
  }

  async function activate(target, snapshot, known) {
    const meta = identity(target.db)
    const prev = current
    try {
      const row = find(meta.id)
      if (pendingMigration(state().archive)) ensure(!legacyRows().some(p => p.id === meta.id))
      if (exporting && exporting.owner !== target)
        ensure(!snapshot.projects[0].photos.some(photo => exporting.photos.has(photo.id)))
      ensure(!row || (row.token === meta.token && (row.file === target.file || !fs.existsSync(row.file))))
      transaction(db, () => {
        clearStats.run(meta.id)
        register({ ...meta, ...require('./stats.cjs').count(snapshot.projects[0].photos), file: target.file, trashed: false })
        db.prepare('UPDATE workspace_v1 SET active=?').run(meta.id)
      })
    } catch (error) {
      if (target !== exporting?.owner) await target.close()
      throw error
    }
    current = target
    resizeRawCache()
    target.activated()
    standby = false
    if (prev !== exporting?.owner) await Promise.resolve(prev.close()).catch(() => {})
    return pack(snapshot, known)
  }
  async function create(directory, project, known) {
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
      await target.saveDelta({ deltaV2: true, full: true,
        packet: { projects: [item], active: item.id, presets: [] } })
      const result = await activate(target, target.loadTransfer('workspace'), known)
      options.pending = pending
      options.samples = samples
      return result
    } catch (error) {
      if (current !== target) {
        await target?.close()
        rollback()
      }
      throw error
    }
  }
  async function saveDelta(change) {
    ensure(!standby)
    const { projectFiles, ...packet } = change.packet
    if (info().legacy) return current.saveDelta({ ...change, packet })
    const item = packet.projects.find(p => p.id === packet.active)
    ensure(item && !item.summary && !item.trashed && change.deltaV2 === true)
    const prior = identity(current.db)
    ensure(prior.id === item.id && prior.revision === change.revision)
    if (presets && change.globals) transaction(db, () => presets.replace(change.globals))
    const totals = require('./stats.cjs').count(item.photos, !change.full && item.photos.length &&
      current.db.prepare('SELECT content FROM photo_edits_v2 WHERE id=?'))
    const finish = stageStats(prior, item.name, change.full ? item.photos.length : undefined, totals)
    let revision
    try {
      revision = await current.saveDelta({ ...change, packet: {
        active: item.id, projects: [item], editAssetsV1: packet.editAssetsV1, presets: [],
      } })
      return revision
    } finally { finish?.(!!revision) }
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
  async function createDraft(name, photos, known) {
    ensure(!info().legacy && draft && typeof name === 'string' && name.trim() && Array.isArray(photos))
    const snapshot = await create(draft.directory, { id: randomUUID(), name, photos, current: photos[0]?.id ?? '' }, known)
    draft = undefined
    return snapshot
  }
  async function example(photos, known) {
    ensure(!info().legacy && !find('demo') && Array.isArray(photos) && photos.length &&
      photos.every((photo, index) => photo.id === 'summer-' + index && Number.isInteger(photo.sample)))
    return create(info().directory, { id: 'demo', name: '夏日原野', photos, current: photos[2]?.id ?? photos[0].id }, known)
  }
  async function open(file, expected, known) {
    if (current.file && !path.relative(file, current.file)) {
      current.assertCurrent()
      ensure(!expected || expected.id === identity(current.db).id)
      return loadTransfer('workspace', known)
    }
    if (exporting?.owner.file === file) {
      ensure(!expected || expected.id === exporting.id)
      return activate(exporting.owner, exporting.owner.loadTransfer('workspace'), known)
    }
    const { target, snapshot } = prepare(file, expected)
    return activate(target, snapshot, known)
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
  async function split(progress) {
    ensure(info().legacy)
    const source = standby ? legacyLibrary() : current
    try {
      await migrate({ source, index: db, folder: destinations.validate(info().directory, true),
        destinations, progress: typeof progress === 'function' ? progress : undefined, commit(rows, globals, active) {
          // A shell-opened standalone project may have been used before
          // migration. Retain presets created there as well as the old set.
          const prior = presets.load()
          if (prior.presets.length) {
            const known = new Set(globals.presets.map(p => JSON.stringify(p)))
            const extra = prior.presets.filter(p => !known.has(JSON.stringify(p)))
            presets.replace({ presets: [...extra, ...globals.presets], presetEdition: globals.presetEdition ?? prior.presetEdition })
          } else presets.replace(globals)
          for (const row of rows) {
            ensure(!find(row.id))
            register(row)
          }
          db.prepare('UPDATE workspace_v1 SET active=?,archive=?').run(active ?? null, rows.length ? 'verified' : null)
        } })
    } finally {
      if (source !== current) await source.close()
    }
    if (!standby) {
      const row = find(state().active)
      try { return await open(row.file, row) } catch {
        await current.close()
        current = idleLibrary()
        resizeRawCache()
        standby = true
      }
    }
    return loadTransfer('workspace')
  }
  let upgrading
  function upgrade(progress) {
    if (!standby || state().archive !== 'legacy') return
    // A killed process leaves the plan resumable. A handled failure instead
    // leaves the old library usable, with a manual choice of folder and retry.
    return upgrading ??= split(progress).catch(error => {
      db.prepare("UPDATE workspace_v1 SET archive='retry' WHERE archive='legacy'").run()
      throw error
    })
  }
  // Keep at most one prior handle, only for a live background job. Its
  // original IDs remain authorized until the last encoder completes.
  async function exportOwner(id, ids) {
    if (id && current.file) {
      ensure(identity(current.db).id === id && !exporting && Array.isArray(ids))
      exporting = { owner: current, id, photos: new Set(ids) }
    } else {
      const previous = exporting
      previous?.owner.prepareExport(null, 0)
      exporting = undefined
      resizeRawCache()
      if (previous && previous.owner !== current) await previous.owner.close()
    }
  }
  function recordExports(id, ids) {
    ensure(exporting?.id === id && exporting.owner !== current)
    const owner = exporting.owner
    owner.assertCurrent()
    const store = owner.db
    let finish
    transaction(store, () => {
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
      if (count) {
        const prior = identity(store)
        finish = stageStats(prior, prior.name, undefined, { edited: 0, exported: count })
        store.prepare("UPDATE catalog SET content=json_set(content,'$.revisionV2',?)").run(randomUUID())
      }
    })
    finish?.(true)
  }

  const api = {
    exportOwner, recordExports, resizeRawCache,
    prepareExport(id, limit) {
      if (id !== null && (exporting ? !exporting.photos.has(id) : current.file)) return
      const owner = exporting?.owner ?? current
      owner.prepareExport(id, limit)
    },
    cachedExportRaws(requests) {
      return (exporting?.owner ?? current).cachedExportRaws(requests, exporting?.photos)
    },
    get proposedDirectory() { return draft?.directory },
    find, info, summaries, scan, suggest, directory, createDraft, example, open, openLegacy, update, backup, split, upgrade,
    copies: () => db.prepare('SELECT token,file FROM migration_copies_v1 ORDER BY rowid').all(),
    checkCopy: (token, remove) => info().migrationCopies && checkCopy(db, token, remove),
    release() {
      ensure(info().archive)
      presets.load(undefined, true) // Recheck shared assets before discarding their archived copies.
      releaseArchive(db, entries(), current, state().archive)
    },
    loadTransfer, thumbnail, saveDelta,
    savePresets(change) {
      ensure(current.file)
      current.assertCurrent()
      ensure(presets)
      return presets.save(change)
    },
    async saveTransfer(packet) {
      ensure(!standby)
      if (info().legacy) return current.saveTransfer(packet)
      return saveDelta({ deltaV2: true, full: true, packet, revision: packet.revisionV2, globals: packet })
    },
    get adoptGenerated() { return current.file ? current.generated.adopt : undefined },
    get extensions() { return current.extensions },
    get decoding() { return current.decoding || !!exporting?.owner.decoding },
    async close() {
      try { await upgrading?.catch(() => {}); await exportOwner(); await current.close() } finally { db.close() }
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
