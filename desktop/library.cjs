const { createRows, readCatalog } = require('./catalog-rows.cjs')
const { DatabaseSync } = require('node:sqlite')
const fs = require('node:fs/promises')
const path = require('node:path')
const { randomUUID, createHash } = require('node:crypto')
const { pngKey } = require('./raw/variant.cjs')
const { checkFbdd } = require('./raw/camera.cjs')
const { inspectPhoto } = require('./photo-info.cjs')
const { sampleFile, sampleBytes, unchanged } = require('./originals/sample.cjs')
const { createRelocator, localPath } = require('./originals/relocate.cjs')
const { createLayerMasters } = require('./layer-masters.cjs')
const { createThumbnails } = require('./thumbnails.cjs')
const { assetId, isAssetId, mapAssets, expandTransfer } = require('./asset-fields.mjs')

function reference(payload) {
  if (typeof payload !== 'string' || !payload.length || payload.length > 32 * 1024 * 1024)
    throw new Error('编辑数据长度无效')
  return assetId(createHash('sha256').update(payload).digest('hex'))
}

const rawCacheLimit = compact => (compact ? 96 : 256) * 1024 ** 2

function openLibrary(filename, { rawExtensions, decodeRaw, decodeRawLinear, indexRaw, expectedRawVariant }, compact = false, startup, options = {}) {
  const db = options.db ?? new DatabaseSync(filename)
  db.exec(`
    PRAGMA trusted_schema=OFF;
    PRAGMA journal_mode=${options.project ? 'DELETE' : 'WAL'};
    PRAGMA synchronous=FULL;
    PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS catalog (id INTEGER PRIMARY KEY CHECK(id=1), content TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS photos (id TEXT PRIMARY KEY, original TEXT, thumbnail TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS original_samples_v1 (
      id TEXT PRIMARY KEY REFERENCES photos(id) ON DELETE CASCADE,
      size INTEGER NOT NULL,
      digest TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS original_platform_v1 (
      id TEXT PRIMARY KEY REFERENCES photos(id) ON DELETE CASCADE,
      platform TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS edit_assets (id TEXT PRIMARY KEY, payload TEXT NOT NULL);
    CREATE TEMP TABLE live (id TEXT PRIMARY KEY);
    CREATE TEMP TABLE live_edit_assets (id TEXT PRIMARY KEY);
  `)
  const rows = createRows(db)
  const pending = options.pending ?? new Map()
  const samples = options.samples ?? new Map()
  // Undo can drop a virtual copy from SQLite before the user presses redo.
  // Remember only the source id created here, never a path from a project.
  const copies = new Map()
  const generated = options.project && require('./projects/generated.cjs').generatedPhotos(db, pending, copies)
  function restored(id) {
    const source = copies.get(id)
    if (!source) return
    return existing.get(source) ?? pending.get(source)
  }
  const raw = new Set(rawExtensions)
  const extensions = ['jpeg', 'jpg', 'webp', 'png', 'bmp', 'avif', ...rawExtensions]
  const links = options.project ? require('./originals/portable.cjs').originalPaths(db, filename, extensions) : undefined
  const relocator = createRelocator(db, detach, links, options.assertCurrent)
  const embedded = generated && db.prepare('SELECT 1 FROM project_generated_v1 WHERE id=?')
  const suffix = (file) => path.extname(file).slice(1).toLowerCase()
  // Never probe a foreign path, even if two systems share POSIX path syntax.
  // Catalogues without platform rows retain the legacy native-path behavior.
  const existing = db.prepare(
    'SELECT original,platform FROM photos LEFT JOIN original_platform_v1 USING(id) WHERE id=?',
  )
  const mark = db.prepare('INSERT INTO original_platform_v1(id,platform) VALUES(?,?)')
  const localFile = (row) => row && localPath(row.original, row.platform) ? row.original : undefined
  function savedSource(id) {
    return links ? links.resolve(id) : { file: localFile(existing.get(id)) }
  }
  // Pending imports were authorized by the picker. A copy, even while
  // pending or restored by redo, must use its source's verified identity.
  function currentSource(id, redo = false) {
    while (copies.has(id) && (pending.has(id) || (redo && !existing.get(id)))) id = copies.get(id)
    return pending.has(id) ? { file: localFile(pending.get(id)) } : savedSource(id)
  }
  const currentFile = (id, redo) => currentSource(id, redo)?.file
  function originalAvailable(id, exportOnly = false) {
    if (typeof id !== 'string') return false
    // A redo can preview its source before the restored row is saved.
    // Proofs and linear RAW may skip read(), so enforce its export check here too.
    if (exportOnly && copies.has(id) && !livePhoto(id)) return false
    if (embedded && (pending.get(id)?.png || embedded.get(id) || (copies.has(id) && embedded.get(copies.get(id))))) return true
    return !!currentFile(id, true)
  }
  const thumbnails = createThumbnails(db)
  const record = db.prepare('INSERT INTO original_samples_v1(id,size,digest) VALUES(?,?,?)')
  const inherited = db.prepare('SELECT size,digest FROM original_samples_v1 WHERE id=?')
  const keep = db.prepare('INSERT INTO live VALUES(?)')
  const getAsset = db.prepare('SELECT payload FROM edit_assets WHERE id=?')
  const insertAsset = db.prepare('INSERT INTO edit_assets VALUES(?,?) ON CONFLICT(id) DO NOTHING')
  const keepAsset = db.prepare('INSERT INTO live_edit_assets SELECT id FROM edit_assets WHERE id=?')
  const put = db.prepare(
    'INSERT INTO catalog(id,content) VALUES(1,?) ON CONFLICT DO UPDATE SET content=excluded.content',
  )
  const masters = createLayerMasters(db, () => readCatalog(db)?.library, options.canSweep)
  // Cache only successful renders. All originals are still stat'ed on access.
  const raws = new Map()
  const rawLinks = new Map()
  const decoding = new Set()
  const captures = new Map()
  const variant = (fbdd, recover) => ':' + fbdd + (recover ? ':recover' : '')
  let focused, focusKnown = false
  function selectRaw(library) {
    if (!startup) return
    const project = library?.projects.find((p) => p.id === library.active)
    const photo = project?.photos.find((p) => p.id === project.current) ?? project?.photos[0]
    const settings = photo?.edit?.develop
    const mode = variant(settings?.fbdd ?? 0, settings?.recover)
    const owner = photo?.raw && !project.trashed ? photo.id + mode : undefined
    if (focusKnown && focused?.owner === owner) return
    focusKnown = true
    if (!owner || focused) void startup.discard()
    focused = owner ? { id: photo.id, owner, mode, camera: photo.camera } : undefined
  }
  async function saveLastRaw() {
    const active = focused
    if (!active || !raws.size) return startup.idle()
    const setting = await startup.configure().catch(() => undefined)
    if (!setting?.enabled) return
    // Cache-only previews never attach a virtual copy to rawLinks. Resolve
    // only the saved photo's authorized path, without decoding or promoting it.
    const file = savedSource(active.id)?.file
    if (!file || !raw.has(suffix(file))) return
    const stat = await fs.stat(file).catch(() => undefined)
    if (!stat?.isFile() || focused !== active || savedSource(active.id)?.file !== file) return
    const entry = rendered(rawKey(file, stat), active.mode)
    if (entry) await startup.save(active.owner, file, stat, await entry.result, entry.variant)
  }
  // Cache-only viewing and shutdown borrow the completed frame for the exact
  // mode, including a successful WASM fallback. Neither probes a decoder.
  function rendered(source, mode) {
    for (const entry of raws.values()) {
      if (entry.source === source && entry.mode === mode && entry.bytes) return entry
    }
  }
  // A virtual copy can reuse the original decode. FBDD is a decode
  // parameter, so each level occupies its own LRU slot.
  function attach(id, key) {
    if (rawLinks.get(id) === key) return
    detach(id)
    rawLinks.set(id, key)
    const row = captures.get(key) ?? { users: 0 }
    row.users++
    captures.set(key, row)
  }
  function detach(id) {
    const key = rawLinks.get(id)
    if (!key) return
    if (focused?.id === id) void startup.discard()
    rawLinks.delete(id)
    if (--captures.get(key).users > 0) return
    captures.delete(key)
    // A pending export can still belong to another photo with no editing link.
    for (const [id, entry] of raws) if (entry.source === key && !entry.exportOnly) retire(id)
  }
  function cameraInfo(id) {
    const data = captures.get(rawLinks.get(id))?.camera
    return data && { ...data }
  }
  let cachedBytes = 0, rawBudget = rawCacheLimit(compact)
  function resizeRawCache(bytes) {
    rawBudget = bytes
    if (cachedBytes > rawBudget) trimRawCache()
  }
  function trimRawCache() {
    // Evict only completed PNGs. Keep the selected variant last if it fits.
    // Raw links, metadata and pending borrowers have independent lifetimes.
    const selected = focused && rawLinks.get(focused.id)
    for (const [key, item] of raws) {
      if (!item.bytes) continue
      if (selected && item.source === selected && item.mode === focused.mode && item.bytes <= rawBudget) continue
      retire(key)
      if (cachedBytes <= rawBudget) break
    }
  }
  function retire(id) {
    const entry = raws.get(id)
    if (entry) cachedBytes -= entry.bytes
    raws.delete(id)
    if (entry && !entry.bytes) entry.controller.abort()
  }
  // Catalog callers can still request a self-contained packet. The editor
  // opts into session-local thumbnail URLs to avoid cloning the image table.
  function loadTransfer(view) {
    if (view !== undefined && view !== 'workspace') throw Error('无效的项目读取方式')
    const record = readCatalog(db)
    if (!record) {
      selectRaw()
      return
    }
    const lib = record.library
    // Check each referenced row once, including when an older app has removed
    // photos. Do not send stale asset rows left in the DB by a downgraded app.
    const values = new Map()
    const manifest = mapAssets(lib, (key) => {
      if (isAssetId(key) && !values.has(key)) {
        const payload = getAsset.get(key)?.payload
        if (!payload || reference(payload) !== key) throw new Error('项目中的编辑数据不完整')
        values.set(key, payload)
      }
      return key
    })
    if (view === 'workspace') thumbnails.attach(manifest)
    else {
      const thumbs = new Map()
      for (const { id, thumbnail } of db.prepare('SELECT id,thumbnail FROM photos').iterate())
        thumbs.set(id, thumbnail)
      for (const project of manifest.projects)
        for (const p of project.photos) {
          p.thumb = thumbs.get(p.id)
          if (!p.thumb) throw new Error('项目中的缩略图记录不完整')
        }
    }
    selectRaw(manifest)
    return { ...manifest, editAssetsV1: [...values],
      ...(view && record.revisionV2 ? { revisionV2: record.revisionV2 } : {}) }
  }
  function load() {
    const packet = loadTransfer()
    return packet && expandTransfer(packet)
  }
  function persistAssets(library, supplied) {
    const live = new Set()
    const inline = new Map()
    const result = mapAssets(library, (value) => {
      const ref = isAssetId(value)
      const key = ref ? value : (inline.get(value) ?? reference(value))
      if (live.has(key)) return key
      // Normal saves carry only new payloads. The plain Library API and
      // legacy projects can also supply an inline value at the field itself.
      if (!ref) {
        inline.set(value, key)
        insertAsset.run(key, value)
      } else if (supplied.has(key)) {
        const payload = supplied.get(key)
        if (reference(payload) !== key) throw new Error('编辑数据校验失败')
        insertAsset.run(key, payload)
        supplied.delete(key)
      }
      if (!keepAsset.run(key).changes) throw new Error('项目中的编辑数据引用丢失')
      live.add(key)
      return key
    })
    if (supplied.size) throw new Error('存在未引用的编辑数据')
    return result
  }
  // Paths come exclusively from native pickers, drop events or process arguments.
  // The serialized project only contains opaque identifiers and edit operations.
  function save({ editAssetsV1, revisionV2: ignored, ...library }, change) {
    const patch = change && !change.full
    if (!library.projects.some((p) => p.id === library.active)) throw new Error('项目无效')
    const supplied = new Map(editAssetsV1)
    if (editAssetsV1 && supplied.size !== editAssetsV1.length) throw new Error('编辑数据引用重复')
    // Verify the mounted document inside the queue, after any asynchronous
    // master writes, and again before making this transaction durable.
    options.assertCurrent?.()
    db.exec('BEGIN IMMEDIATE')
    const inserted = []
    const kept = new Set()
    const aliases = new Map()
    let header, focus
    try {
      const base = change && rows.base(change.revision)
      if (patch && (!base?.revisionV2 || !change.revision || library.presets?.length))
        throw Error('项目记录不完整或已更改')
      db.exec('DELETE FROM live; DELETE FROM live_edit_assets;')
      const projects = library.projects.map((project) => ({
        ...project,
        photos: project.photos.map((photo) => {
          const { id, thumb, ...rest } = photo
          if (!patch && !existing.get(id)) {
            const parent = restored(id)
            if (parent) pending.set(id, parent)
            if (!pending.has(id) && !/^summer-\d+$/.test(id)) throw new Error('缺少已授权的原片引用')
            const entry = pending.get(id)
            thumbnails.add(id, entry?.original ?? null, thumb, copies.get(id), aliases)
            if (entry?.platform != null) mark.run(id, entry.platform)
            const source = copies.get(id) ?? id
            const sample = samples.get(source) ?? (parent && inherited.get(source))
            if (sample) {
              record.run(id, sample.size, sample.digest)
              if (entry?.original) links?.register(id, entry.original, copies.get(id), entry.platform)
            }
            if (generated) generated.insert(id, entry)
            inserted.push(id)
          }
          if (!patch) {
            keep.run(id)
            kept.add(id)
          }
          const camera = rest.raw && cameraInfo(id)
          if (camera) rest.camera = camera
          return { id, ...rest }
        }),
      }))
      const manifest = persistAssets({ ...library, projects }, supplied)
      masters.check(manifest)
      if (change) header = rows.store(manifest, patch ? base : undefined)
      else rows.clear()
      put.run(JSON.stringify(header ?? manifest))
      if (!patch) db.exec(`
        DELETE FROM photos WHERE id NOT IN (SELECT id FROM live);
        DELETE FROM edit_assets WHERE id NOT IN (SELECT id FROM live_edit_assets);
      `)
      if (!patch && generated) generated.collect()
      if (patch && startup) focus = rows.focus(header)
      options.assertCurrent?.()
      db.exec('COMMIT')
    } catch (error) {
      // A failing trigger or a disk error may already have aborted SQLite's transaction.
      if (db.isTransaction) db.exec('ROLLBACK')
      throw error
    }
    if (patch) {
      if (startup) selectRaw(focus)
      return header.revisionV2
    }
    thumbnails.committed(kept, aliases)
    for (const id of inserted) {
      pending.delete(id)
      samples.delete(id)
    }
    revokeRemoved()
    for (const id of rawLinks.keys()) if (!kept.has(id) && !pending.has(id)) detach(id)
    selectRaw(library)
    return header?.revisionV2
  }
  async function scan(paths) {
    const files = new Set()
    for (const file of paths) {
      if (!localPath(file)) continue
      const stat = await fs.stat(file).catch(() => null)
      if (stat?.isDirectory()) {
        const entries = await fs.readdir(file, { withFileTypes: true })
        entries.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN', { numeric: true }))
        for (const e of entries) {
          if (!e.isFile() || !extensions.includes(suffix(e.name))) continue
          const candidate = path.join(file, e.name)
          if (localPath(candidate)) files.add(candidate)
        }
      } else if (stat?.isFile() && extensions.includes(suffix(file))) files.add(file)
    }
    return [...files].map((file) => {
      const id = randomUUID()
      pending.set(id, { original: file, platform: process.platform })
      return { id, name: path.basename(file), raw: raw.has(suffix(file)) }
    })
  }
  function originalSource(id) {
    const source = currentSource(id, true)
    if (!source?.file) throw new Error('未找到原片')
    return source
  }
  const original = id => originalSource(id).file
  // New standalone photos must meet the same path rules as saved originals.
  // Check on demand before decoding, not while listing an entire directory.
  async function sourceStat(id, file) {
    if (!links || !pending.has(id) || copies.has(id)) return fs.stat(file)
    const stat = await fs.lstat(file)
    if (!stat.isFile() || stat.nlink !== 1 || path.relative(file, await fs.realpath(file)))
      throw Error('请选择本机磁盘上的普通照片文件')
    return stat
  }
  const rawKey = (file, stat) => [file, stat.dev, stat.ino, stat.ctimeMs, stat.mtimeMs, stat.size].join(':')
  async function photoInfo(id) {
    if (typeof id !== 'string' || !/^[a-f0-9-]{36}$/i.test(id)) return {}
    // Only current catalogue entries and picker-authorized pending imports.
    // A deleted virtual copy's redo link does not confer access here.
    const current = () => currentFile(id)
    try {
      const file = current()
      if (!file) return {}
      const cached = raw.has(suffix(file)) ? (stat) => captures.get(rawKey(file, stat))?.camera : undefined
      const info = await inspectPhoto(file, cached)
      return current() === file ? info : {}
    } catch {
      return {} // Missing files and stale entries never leak paths to the UI.
    }
  }
  // One compressed original, never a decoded frame. A speculative read
  // cannot import a file, borrow a RAW, or grant permission to export it.
  let ahead
  function prepareExport(id, limit) {
    ahead?.controller.abort()
    ahead = undefined
    if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/i.test(id) ||
        !Number.isSafeInteger(limit) || limit <= 0 || !livePhoto(id)) return
    const file = currentFile(id)
    if (!file || raw.has(suffix(file))) return
    const controller = new AbortController()
    ahead = { id, controller, read: prefetch(file, limit, controller.signal).catch(() => undefined) }
  }
  async function prefetch(file, limit, signal) {
    const handle = await fs.open(file, 'r')
    try {
      // Limit the read on the handle we inspected, even if the path is
      // replaced or the file grows. Yield between chunks for foreground I/O.
      const stat = await handle.stat()
      if (signal.aborted || !stat.isFile() || stat.size > Math.min(limit, 64 * 1024 ** 2)) return
      const bytes = Buffer.allocUnsafe(stat.size)
      let offset = 0
      while (offset < bytes.length) {
        signal.throwIfAborted()
        const part = await handle.read(bytes, offset, Math.min(bytes.length - offset, 512 * 1024), offset)
        if (!part.bytesRead) return
        offset += part.bytesRead
      }
      return { key: rawKey(file, stat), bytes }
    } finally {
      await handle.close()
    }
  }
  async function readBytes(id, file, stat, signal, exportOnly) {
    if (exportOnly && ahead?.id === id) {
      const slot = ahead
      ahead = undefined
      const stop = () => slot.controller.abort()
      signal?.addEventListener('abort', stop, { once: true })
      const ready = await slot.read
      signal?.removeEventListener('abort', stop)
      signal?.throwIfAborted()
      if (ready?.key === rawKey(file, stat)) return ready.bytes
    }
    return fs.readFile(file, { signal })
  }
  async function read(id, fbdd = 0, recover = false, cacheOnly = false, signal, exportOnly = false) {
    signal?.throwIfAborted()
    checkFbdd(fbdd)
    // A deleted copy's redo link is not an export authorization.
    if (exportOnly && copies.has(id) && !livePhoto(id)) throw Error('未找到原片')
    if (generated && !cacheOnly) {
      const image = generated.read(id)
      if (image) return image
    }
    if (typeof recover !== 'boolean') throw new TypeError('高光设置无效')
    const { file, info } = originalSource(id)
    const camera = raw.has(suffix(file))
    // Project resolution already checks the file with bigint lstat before
    // and after a read. RAW and export cache keys use regular Stats instead.
    const verified = !camera && !exportOnly && info
    const stat = verified || await sourceStat(id, file).catch((error) => {
      if (!cacheOnly && focused?.id === id) void startup.discard()
      throw error
    })
    if (!stat.isFile() || stat.size > 512 * 1024 * 1024) {
      if (!cacheOnly && focused?.id === id) void startup.discard()
      throw new Error('照片过大或不可读')
    }
    signal?.throwIfAborted()
    // An automatic preview may borrow a finished PNG. Never wait on, start
    // or promote a RAW decode ahead of the user's next photo or export.
    if (cacheOnly) {
      if (exportOnly && currentFile(id) !== file) throw Error('未找到原片')
      const cached = camera && rendered(rawKey(file, stat), variant(fbdd, recover))
      if (!cached?.bytes) throw Error('RAW 解码缓存不可用')
      return cached.result
    }
    if (!camera && fbdd) throw Error('Bayer 去噪仅适用于 RAW 原片')
    if (!camera && recover) throw Error('高光保护仅适用于 RAW 原片')
    const bytes = camera ? await readRaw(id, file, stat, fbdd, recover, signal, exportOnly)
      : await readBytes(id, file, stat, signal, exportOnly)
    signal?.throwIfAborted()
    const after = originalSource(id)
    if (after.file !== file) throw Error('未找到原片')
    if (verified) {
      if (!after.info || !unchanged(verified, after.info)) throw Error('未找到原片')
    } else if ((links || exportOnly) && rawKey(file, stat) !== rawKey(file, await fs.stat(file)))
      throw Error('未找到原片')
    await captureImport(id, file, stat, camera ? undefined : bytes)
    if (exportOnly && currentFile(id) !== file) throw Error('未找到原片')
    return bytes
  }
  async function captureImport(id, file, stat, bytes) {
    // Capture only newly imported originals. Do not silently trust whatever
    // happens to be at a legacy catalog path when an old project is opened.
    if (pending.get(id)?.original === file && !copies.has(id) && !samples.has(id)) {
      const sample = bytes ? sampleBytes(bytes) : await sampleFile(file)
      const after = links ? await fs.lstat(file) : await fs.stat(file)
      if (
        (links && (!after.isFile() || after.nlink !== 1)) ||
        sample.size !== stat.size ||
        stat.dev !== after.dev ||
        stat.ino !== after.ino ||
        stat.mtimeMs !== after.mtimeMs ||
        stat.ctimeMs !== after.ctimeMs ||
        stat.size !== after.size
      )
        throw Error('原片在导入期间发生了变化，请重新导入')
      if (pending.get(id)?.original === file) samples.set(id, sample)
    }
  }
  // A full linear import can supply the thumbnail and the working pixels.
  // Preserve the same pending-import identity and relocation safeguards as
  // the half-resolution index path. Never enroll a legacy path or copy.
  async function captureLinearImport(id, camera) {
    const file = localFile(pending.get(id))
    if (!file || copies.has(id) || !raw.has(suffix(file))) throw Error('未找到原片')
    const stat = await sourceStat(id, file)
    await captureImport(id, file, stat)
    if (pending.get(id)?.original !== file) throw Error('原片在导入期间发生了变化，请重新导入')
    const source = rawKey(file, stat)
    attach(id, source)
    if (camera) captures.get(source).camera = camera
  }
  async function rawIndex(id) {
    if (typeof id !== 'string' || !pending.has(id) || copies.has(id)) return
    const file = localFile(pending.get(id))
    if (!file || !indexRaw || !raw.has(suffix(file))) return
    const stat = await sourceStat(id, file)
    // The optional second worker has a bounded input and pixel count. Tiny
    // fixtures and oversized frames go straight through the full decoder.
    if (!stat.isFile() || stat.size < 512 * 1024 || stat.size > 128 * 1024 * 1024) return
    // A camera whose half-size processing fails may still support normal
    // development. Keep the full-size reader as the compatibility path.
    const index = await indexRaw(file, compact).catch(() => undefined)
    if (!index || pending.get(id)?.original !== file) return
    await captureImport(id, file, stat)
    if (pending.get(id)?.original !== file) return
    const source = rawKey(file, stat)
    attach(id, source)
    captures.get(source).camera = index.camera
    return index
  }
  // Internal high-precision source. Keep the ID authorization boundary and
  // avoid putting large mutable/transferable buffers in the PNG caches.
  async function readRawLinear(id, options) {
    const file = original(id)
    if (!decodeRawLinear || !raw.has(suffix(file))) throw Error('RAW 输出像素格式不支持')
    const before = await sourceStat(id, file)
    if (!before.isFile() || before.size > 512 * 1024 * 1024) throw Error('照片过大或不可读')
    const { camera, ...frame } = await decodeRawLinear(file, options)
    if (original(id) !== file || rawKey(file, before) !== rawKey(file, await fs.stat(file)))
      throw Error('原片在导入期间发生了变化，请重新导入')
    // Store only the sanitized summary with the revision. Keep the original
    // transfer contract free of camera data and avoid another decode.
    if (camera) {
      const source = rawKey(file, before)
      attach(id, source)
      captures.get(source).camera = camera
    }
    return frame
  }
  function livePhoto(id) {
    while (pending.has(id) && copies.has(id)) id = copies.get(id)
    return pending.has(id) || !!existing.get(id)
  }
  function revokeRemoved() {
    if (ahead && !livePhoto(ahead.id)) prepareExport(null, 0)
    for (const entry of decoding) {
      for (const user of entry.users) if (!livePhoto(user.id)) user.revoke()
    }
  }
  // The promise belongs to the source+variant. A cancelled consumer never
  // owns another tab's decode, nor a completed cache entry.
  function borrow(entry, id, signal, exportOnly) {
    if (entry.bytes) return entry.result
    return new Promise((resolve, reject) => {
      const user = { id, exportOnly, revoke: () => finish(reject, Error('未找到原片')) }
      entry.users.add(user)
      function finish(callback, value) {
        if (!entry.users.delete(user)) return
        signal?.removeEventListener('abort', stop)
        if (!entry.bytes && raws.get(entry.key) === entry) {
          if (!entry.users.size) retire(entry.key)
          else if (!exportOnly) entry.exportOnly = [...entry.users].every(user => user.exportOnly)
        }
        callback(value)
      }
      const stop = () => finish(reject, signal.reason)
      entry.result.then(data => finish(resolve, data), error => finish(reject, error))
      if (signal?.aborted) stop()
      else signal?.addEventListener('abort', stop, { once: true })
    })
  }
  function rawRequest(source, mode, expected) {
    const key = source + mode + ':' + pngKey(expected)
    let current = raws.get(key)
    if (!current && (!expected || expected.decoder === 'libraw-native')) {
      // Keep the actual PNG for this live request, including legacy readers
      // that report a decoder only after rendering. Never guess on disk.
      const previous = rendered(source, mode)
      if (previous?.request === key && (!expected || previous.variant?.fallback)) current = previous
    }
    return { key, current }
  }
  // A scheduling hint only. Cold photos never touch the filesystem. A real
  // read still checks the authorized original, revision and decoder again.
  async function cachedExportRaws(requests, allowed) {
    const hits = []
    if (!raws.size || !Array.isArray(requests)) return hits
    for (const request of requests) {
      const id = request?.id
      if (allowed && !allowed.has(id)) continue
      const source = rawLinks.get(id) ?? rawLinks.get(copies.get(id))
      if (!source || typeof request.recover !== 'boolean') continue
      try {
        const { fbdd, recover } = request
        checkFbdd(fbdd)
        const mode = variant(fbdd, recover)
        if (!rendered(source, mode)) continue
        const file = currentFile(id)
        if (!file) continue
        const expected = expectedRawVariant && await expectedRawVariant(fbdd, recover)
        if (rawKey(file, await fs.stat(file)) === source && currentFile(id) === file &&
            rawRequest(source, mode, expected).current?.bytes) hits.push(id)
      } catch { /* Offline or changed originals are handled by the normal per-photo read. */ }
    }
    return hits
  }
  async function readRaw(id, file, stat, fbdd, recover, signal, exportOnly) {
    const source = rawKey(file, stat)
    const mode = variant(fbdd, recover)
    const expected = expectedRawVariant && await expectedRawVariant(fbdd, recover)
    signal?.throwIfAborted()
    if ((exportOnly ? currentFile(id) : original(id)) !== file) throw Error('原片在导入期间发生了变化，请重新导入')
    if (!exportOnly) attach(id, source)
    const { key, current } = rawRequest(source, mode, expected)
    if (current) {
      if (!exportOnly) {
        current.exportOnly = false
        raws.delete(current.key)
        raws.set(current.key, current)
      }
      return borrow(current, id, signal, exportOnly)
    }
    const entry = { bytes: 0, source, mode, request: key, key, controller: new AbortController(), users: new Set(), exportOnly }
    // Never label the worker's fallback with the anticipated native backend.
    const onVariant = (actual) => { entry.variant = actual }
    const notify = (camera) => {
      if (!entry.exportOnly && raws.get(key) === entry) captures.get(source).camera = camera
    }
    entry.result = Promise.resolve().then(async () => {
      const active = focused
      if (active?.id === id && active.mode === mode && active.camera) {
        const cached = await startup.load(active.owner, file, stat, expected)
        if (cached) {
          onVariant(expected)
          notify(active.camera)
          return cached
        }
      }
      entry.controller.signal.throwIfAborted()
      return decodeRaw(file, fbdd, notify, recover, { onVariant, signal: entry.controller.signal })
    }).then(bytes => {
      entry.controller.signal.throwIfAborted()
      if (raws.get(key) === entry) {
        // Share an in-flight export with the editor, but never admit an
        // export-only result to the editing LRU or startup cache.
        if (entry.exportOnly) {
          raws.delete(key)
          return bytes
        }
        const actual = source + mode + ':' + pngKey(entry.variant)
        // Keep one completed result for this source/mode. A changed helper
        // or a native failure may have made the pending key obsolete.
        for (const [other, item] of raws) {
          if (item.bytes && item.source === source && item.mode === mode) retire(other)
        }
        if (actual !== key) {
          raws.delete(key)
          entry.key = actual
          raws.set(actual, entry)
        }
        entry.bytes = bytes.length
        if (entry.bytes > rawBudget) raws.delete(actual)
        else {
          cachedBytes += entry.bytes
          if (cachedBytes > rawBudget) trimRawCache()
        }
      }
      return bytes
    }).catch(error => {
      if (raws.get(key) === entry) retire(key)
      throw error
    }).finally(() => decoding.delete(entry))
    decoding.add(entry)
    raws.set(key, entry)
    return borrow(entry, id, signal, exportOnly)
  }
  // The renderer releases only rejected/unconsumed imports or aliases that
  // have left undo history. Save and release share the same transaction queue.
  function discard(ids) {
    if (!Array.isArray(ids) || ids.some(id => typeof id !== 'string')) throw Error('无效的照片引用')
    const released = []
    for (const id of ids) {
      if (!pending.has(id) && !copies.has(id)) continue
      copies.delete(id)
      pending.delete(id)
      samples.delete(id)
      if (!existing.get(id)) released.push(id)
    }
    revokeRemoved()
    for (const id of released) detach(id)
  }
  function copy(id) {
    const file = existing.get(id)
    if (!file && !pending.has(id)) throw new Error('照片不存在')
    const next = randomUUID()
    copies.set(next, id)
    pending.set(next, file ?? pending.get(id))
    if (rawLinks.has(id)) attach(next, rawLinks.get(id))
    return next
  }
  function release() {
    relocator.close()
    thumbnails.clear()
    if (!options.samples) samples.clear()
    rawLinks.clear()
    copies.clear()
    captures.clear()
    raws.clear()
    db.close()
  }
  let closing
  return {
    db, generated, masters,
    load,
    loadTransfer,
    thumbnail: thumbnails.read,
    storeLayerMaster: masters.store,
    loadLayerMaster: masters.load,
    saveDelta: (change) => masters.enqueue(() => {
      if (change?.deltaV2 !== true || typeof change.full !== 'boolean') throw Error('项目无效')
      return save(change.packet, change)
    }),
    saveTransfer: (library) => masters.enqueue(() => save(library)),
    save,
    scan,
    discard: ids => masters.enqueue(() => discard(ids)),
    get decoding() { return decoding.size > 0 },
    original,
    reveal: id => embedded && (pending.get(id)?.png || embedded.get(id)) ? filename : original(id),
    originalAvailable,
    cachedExportRaws,
    resizeRawCache,
    prepareExport,
    copy,
    read,
    rawIndex,
    readRawLinear,
    captureLinearImport,
    cameraInfo,
    photoInfo,
    relocate: relocator.run,
    extensions,
    close() {
      if (closing || db.isOpen === false) return closing
      prepareExport(null, 0)
      const idle = masters.close()
      if (!idle && !startup && !decoding.size) return release()
      const drains = [...decoding].map(entry => {
        entry.controller.abort()
        return entry.result
      })
      closing = Promise.allSettled([idle, ...drains]).then(() => startup && saveLastRaw()).finally(release)
      return closing
    },
  }
}
module.exports = { openLibrary, rawCacheLimit }
