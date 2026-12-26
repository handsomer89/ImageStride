const { DatabaseSync } = require('node:sqlite')
const fs = require('node:fs/promises')
const path = require('node:path')
const { randomUUID, createHash } = require('node:crypto')
const { checkFbdd } = require('./raw/camera.cjs')
const { inspectPhoto } = require('./photo-info.cjs')
const { sampleFile, sampleBytes } = require('./originals/sample.cjs')
const { createRelocator } = require('./originals/relocate.cjs')
const { assetId, isAssetId, mapAssets, expandTransfer } = require('./asset-fields.mjs')

function reference(payload) {
  if (typeof payload !== 'string' || !payload.length || payload.length > 32 * 1024 * 1024)
    throw new Error('编辑数据长度无效')
  return assetId(createHash('sha256').update(payload).digest('hex'))
}

function openLibrary(filename, { rawExtensions, decodeRaw }, compact = false) {
  const db = new DatabaseSync(filename)
  db.exec(`
    PRAGMA journal_mode=WAL;
    PRAGMA synchronous=FULL;
    PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS catalog (id INTEGER PRIMARY KEY CHECK(id=1), content TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS photos (id TEXT PRIMARY KEY, original TEXT, thumbnail TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS original_samples_v1 (
      id TEXT PRIMARY KEY REFERENCES photos(id) ON DELETE CASCADE,
      size INTEGER NOT NULL,
      digest TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS edit_assets (id TEXT PRIMARY KEY, payload TEXT NOT NULL);
    CREATE TEMP TABLE live (id TEXT PRIMARY KEY);
    CREATE TEMP TABLE live_edit_assets (id TEXT PRIMARY KEY);
  `)
  const pending = new Map()
  const samples = new Map()
  const relocator = createRelocator(db, detach)
  // Undo can drop a virtual copy from SQLite before the user presses redo.
  // Remember only the source id created here, never a path from a project.
  const copies = new Map()
  function restored(id) {
    const source = copies.get(id)
    if (!source) return
    return existing.get(source) ?? (pending.has(source) ? { original: pending.get(source) } : undefined)
  }
  const raw = new Set(rawExtensions)
  const extensions = ['jpeg', 'jpg', 'webp', 'png', 'bmp', 'avif', ...rawExtensions]
  const suffix = (file) => path.extname(file).slice(1).toLowerCase()
  const existing = db.prepare('SELECT original FROM photos WHERE id=?')
  const insert = db.prepare('INSERT INTO photos(id,original,thumbnail) VALUES(?,?,?)')
  const record = db.prepare('INSERT INTO original_samples_v1(id,size,digest) VALUES(?,?,?)')
  const inherited = db.prepare('SELECT size,digest FROM original_samples_v1 WHERE id=?')
  const keep = db.prepare('INSERT INTO live VALUES(?)')
  const getAsset = db.prepare('SELECT payload FROM edit_assets WHERE id=?')
  const insertAsset = db.prepare('INSERT INTO edit_assets VALUES(?,?) ON CONFLICT(id) DO NOTHING')
  const keepAsset = db.prepare('INSERT INTO live_edit_assets SELECT id FROM edit_assets WHERE id=?')
  const put = db.prepare(
    'INSERT INTO catalog(id,content) VALUES(1,?) ON CONFLICT DO UPDATE SET content=excluded.content',
  )
  // Cache only successful renders. All originals are still stat'ed on access.
  const raws = new Map()
  const rawLinks = new Map()
  const captures = new Map()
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
    rawLinks.delete(id)
    if (--captures.get(key).users > 0) return
    captures.delete(key)
    for (let level = 0; level <= 2; level++) {
      retire(key + ':' + level)
      retire(key + ':' + level + ':recover')
    }
  }
  function cameraInfo(id) {
    const data = captures.get(rawLinks.get(id))?.camera
    return data && { ...data }
  }
  let cachedBytes = 0
  function retire(id) {
    const entry = raws.get(id)
    if (entry) cachedBytes -= entry.bytes
    raws.delete(id)
  }
  function loadTransfer() {
    const record = db.prepare('SELECT content FROM catalog WHERE id=1').get()
    if (!record) return
    const lib = JSON.parse(record.content)
    const thumbs = new Map(
      db
        .prepare('SELECT id,thumbnail FROM photos')
        .all()
        .map((p) => [p.id, p.thumbnail]),
    )
    for (const project of lib.projects)
      for (const p of project.photos) {
        p.thumb = thumbs.get(p.id)
        if (!p.thumb) throw new Error('项目中的缩略图记录不完整')
      }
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
    return { ...manifest, editAssetsV1: [...values] }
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
  function save({ editAssetsV1, ...library }) {
    if (!library.projects.some((p) => p.id === library.active)) throw new Error('项目无效')
    const supplied = new Map(editAssetsV1)
    if (editAssetsV1 && supplied.size !== editAssetsV1.length) throw new Error('编辑数据引用重复')
    db.exec('BEGIN IMMEDIATE')
    const inserted = []
    const kept = new Set()
    try {
      db.exec('DELETE FROM live; DELETE FROM live_edit_assets;')
      const projects = library.projects.map((project) => ({
        ...project,
        photos: project.photos.map((photo) => {
          const { id, thumb, ...rest } = photo
          if (!existing.get(id)) {
            const parent = restored(id)
            if (parent) pending.set(id, parent.original)
            if (!pending.has(id) && !/^summer-\d+$/.test(id)) throw new Error('缺少已授权的原片引用')
            if (typeof thumb !== 'string' || !thumb.startsWith('data:image/')) throw new Error('缩略图无效')
            insert.run(id, pending.get(id) ?? null, thumb)
            const source = copies.get(id) ?? id
            const sample = samples.get(source) ?? (parent && inherited.get(source))
            if (sample) record.run(id, sample.size, sample.digest)
            inserted.push(id)
          }
          keep.run(id)
          kept.add(id)
          const camera = rest.raw && cameraInfo(id)
          if (camera) rest.camera = camera
          return { id, ...rest }
        }),
      }))
      put.run(JSON.stringify(persistAssets({ ...library, projects }, supplied)))
      db.exec(`
        DELETE FROM photos WHERE id NOT IN (SELECT id FROM live);
        DELETE FROM edit_assets WHERE id NOT IN (SELECT id FROM live_edit_assets);
        COMMIT;
      `)
    } catch (error) {
      // A failing trigger or a disk error may already have aborted SQLite's transaction.
      if (db.isTransaction) db.exec('ROLLBACK')
      throw error
    }
    for (const id of inserted) {
      pending.delete(id)
      samples.delete(id)
    }
    for (const id of rawLinks.keys()) if (!kept.has(id) && !pending.has(id)) detach(id)
  }
  async function scan(paths) {
    const files = new Set()
    for (const file of paths) {
      if (typeof file !== 'string' || !path.isAbsolute(file)) continue
      const stat = await fs.stat(file).catch(() => null)
      if (stat?.isDirectory()) {
        const entries = await fs.readdir(file, { withFileTypes: true })
        entries.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN', { numeric: true }))
        for (const e of entries)
          if (e.isFile() && extensions.includes(suffix(e.name))) files.add(path.join(file, e.name))
      } else if (stat?.isFile() && extensions.includes(suffix(file))) files.add(file)
    }
    return [...files].map((file) => {
      const id = randomUUID()
      pending.set(id, file)
      return { id, name: path.basename(file), raw: raw.has(suffix(file)) }
    })
  }
  function original(id) {
    const file = pending.get(id) ?? existing.get(id)?.original ?? restored(id)?.original
    if (!file) throw new Error('未找到原片')
    return file
  }
  const rawKey = (file, stat) => file + ':' + stat.mtimeMs + ':' + stat.size
  async function photoInfo(id) {
    if (typeof id !== 'string' || !/^[a-f0-9-]{36}$/i.test(id)) return {}
    // Only current catalogue entries and picker-authorized pending imports.
    // A deleted virtual copy's redo link does not confer access here.
    const current = () => pending.get(id) ?? existing.get(id)?.original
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
  async function read(id, fbdd = 0, recover = false) {
    checkFbdd(fbdd)
    if (typeof recover !== 'boolean') throw new TypeError('高光设置无效')
    const file = original(id)
    const stat = await fs.stat(file)
    if (!stat.isFile() || stat.size > 512 * 1024 * 1024) throw new Error('照片过大或不可读')
    const camera = raw.has(suffix(file))
    if (!camera && fbdd) throw Error('Bayer 去噪仅适用于 RAW 原片')
    if (!camera && recover) throw Error('高光保护仅适用于 RAW 原片')
    const bytes = camera ? await readRaw(id, file, stat, fbdd, recover) : await fs.readFile(file)
    // Capture only newly imported originals. Do not silently trust whatever
    // happens to be at a legacy catalog path when an old project is opened.
    if (pending.get(id) === file && !copies.has(id) && !samples.has(id)) {
      const sample = camera ? await sampleFile(file) : sampleBytes(bytes)
      const after = await fs.stat(file)
      if (
        sample.size !== stat.size ||
        stat.dev !== after.dev ||
        stat.ino !== after.ino ||
        stat.mtimeMs !== after.mtimeMs ||
        stat.ctimeMs !== after.ctimeMs ||
        stat.size !== after.size
      )
        throw Error('原片在导入期间发生了变化，请重新导入')
      if (pending.get(id) === file) samples.set(id, sample)
    }
    return bytes
  }
  async function readRaw(id, file, stat, fbdd, recover) {
    const source = rawKey(file, stat)
    attach(id, source)
    const key = source + ':' + fbdd + (recover ? ':recover' : '')
    const current = raws.get(key)
    if (current) {
      raws.delete(key)
      raws.set(key, current)
      return current.result
    }
    const entry = { bytes: 0 }
    entry.result = Promise.resolve().then(() =>
      decodeRaw(
        file,
        fbdd,
        (camera) => {
          if (raws.get(key) === entry) captures.get(source).camera = camera
        },
        recover,
      ),
    )
    raws.set(key, entry)
    try {
      const bytes = await entry.result
      if (raws.get(key) === entry) {
        entry.bytes = bytes.length
        cachedBytes += entry.bytes
        for (const [key, item] of raws) {
          if (cachedBytes <= (compact ? 96 : 256) * 1024 * 1024 && raws.size <= (compact ? 2 : 5)) break
          if (item.bytes) retire(key)
        }
      }
      return bytes
    } catch (error) {
      if (raws.get(key) === entry) retire(key)
      throw error
    }
  }
  // Compatibility method for direct catalog callers. Never bind a caller-
  // provided path to renderer IPC. The application uses relocate below.
  async function locate(id, selected) {
    const expected = original(id)
    if (path.basename(expected).toLowerCase() !== path.basename(selected).toLowerCase())
      throw new Error('请选择与原片同名的文件')
    if (!(await fs.stat(selected)).isFile()) return false
    db.prepare('UPDATE photos SET original=? WHERE id=?').run(selected, id)
    detach(id)
    return true
  }
  function copy(id) {
    const file = existing.get(id)
    if (!file && !pending.has(id)) throw new Error('照片不存在')
    const next = randomUUID()
    copies.set(next, id)
    pending.set(next, file ? file.original : pending.get(id))
    if (rawLinks.has(id)) attach(next, rawLinks.get(id))
    return next
  }
  return {
    load,
    loadTransfer,
    save,
    scan,
    original,
    copy,
    read,
    cameraInfo,
    photoInfo,
    locate,
    relocate: relocator.run,
    extensions,
    close: () => {
      relocator.close()
      samples.clear()
      rawLinks.clear()
      copies.clear()
      captures.clear()
      raws.clear()
      db.close()
    },
  }
}
module.exports = { openLibrary }
