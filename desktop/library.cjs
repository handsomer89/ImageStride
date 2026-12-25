const { DatabaseSync } = require('node:sqlite')
const fs = require('node:fs/promises')
const path = require('node:path')
const { randomUUID } = require('node:crypto')

function openLibrary(filename, { rawExtensions, decodeRaw }, compact = false) {
  const db = new DatabaseSync(filename)
  db.exec(`
    PRAGMA journal_mode=WAL;
    PRAGMA synchronous=FULL;
    PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS catalog (id INTEGER PRIMARY KEY CHECK(id=1), content TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS photos (id TEXT PRIMARY KEY, original TEXT, thumbnail TEXT NOT NULL);
    CREATE TEMP TABLE live (id TEXT PRIMARY KEY);
  `)
  const pending = new Map()
  const raw = new Set(rawExtensions)
  const extensions = ['jpeg', 'jpg', 'webp', 'png', 'bmp', 'avif', ...rawExtensions]
  const suffix = (file) => path.extname(file).slice(1).toLowerCase()
  const existing = db.prepare('SELECT original FROM photos WHERE id=?')
  const insert = db.prepare('INSERT INTO photos(id,original,thumbnail) VALUES(?,?,?)')
  const keep = db.prepare('INSERT INTO live VALUES(?)')
  const put = db.prepare(
    'INSERT INTO catalog(id,content) VALUES(1,?) ON CONFLICT DO UPDATE SET content=excluded.content',
  )
  // Cache only successful renders. All originals are still stat'ed on access.
  const raws = new Map()
  let cachedBytes = 0
  function retire(id) {
    const entry = raws.get(id)
    if (entry) cachedBytes -= entry.bytes
    raws.delete(id)
  }
  function load() {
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
    return lib
  }
  // Paths come exclusively from native pickers, drop events or process arguments.
  // The serialized project only contains opaque identifiers and edit operations.
  function save(library) {
    if (!library.projects.some((p) => p.id === library.active)) throw new Error('项目无效')
    db.exec('BEGIN IMMEDIATE; DELETE FROM live;')
    const inserted = []
    try {
      const projects = library.projects.map((project) => ({
        ...project,
        photos: project.photos.map((photo) => {
          const { id, thumb, ...rest } = photo
          if (!existing.get(id)) {
            if (!pending.has(id) && !/^summer-\d+$/.test(id)) throw new Error('缺少已授权的原片引用')
            if (typeof thumb !== 'string' || !thumb.startsWith('data:image/')) throw new Error('缩略图无效')
            insert.run(id, pending.get(id) ?? null, thumb)
            inserted.push(id)
          }
          keep.run(id)
          return { id, ...rest }
        }),
      }))
      put.run(JSON.stringify({ ...library, projects }))
      db.exec('DELETE FROM photos WHERE id NOT IN (SELECT id FROM live); COMMIT;')
      for (const id of inserted) pending.delete(id)
      for (const id of raws.keys()) if (!existing.get(id) && !pending.has(id)) retire(id)
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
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
    const file = pending.get(id) ?? existing.get(id)?.original
    if (!file) throw new Error('未找到原片')
    return file
  }
  async function read(id) {
    const file = original(id)
    const stat = await fs.stat(file)
    if (!stat.isFile() || stat.size > 512 * 1024 * 1024) throw new Error('照片过大或不可读')
    if (!raw.has(suffix(file))) return fs.readFile(file)
    const key = file + ':' + stat.mtimeMs + ':' + stat.size
    const current = raws.get(id)
    if (current?.key === key) {
      raws.delete(id)
      raws.set(id, current)
      return current.result
    }
    retire(id)
    const entry = { key, result: decodeRaw(file), bytes: 0 }
    raws.set(id, entry)
    try {
      const bytes = await entry.result
      if (raws.get(id) === entry) {
        entry.bytes = bytes.length
        cachedBytes += entry.bytes
        for (const [key, item] of raws) {
          if (cachedBytes <= (compact ? 96 : 256) * 1024 * 1024 && raws.size <= (compact ? 2 : 5)) break
          if (item.bytes) retire(key)
        }
      }
      return bytes
    } catch (error) {
      if (raws.get(id) === entry) retire(id)
      throw error
    }
  }
  async function locate(id, selected) {
    const expected = original(id)
    if (path.basename(expected).toLowerCase() !== path.basename(selected).toLowerCase())
      throw new Error('请选择与原片同名的文件')
    if (!(await fs.stat(selected)).isFile()) return false
    db.prepare('UPDATE photos SET original=? WHERE id=?').run(selected, id)
    retire(id)
    return true
  }
  function copy(id) {
    const file = existing.get(id)
    if (!file && !pending.has(id)) throw new Error('照片不存在')
    const next = randomUUID()
    pending.set(next, file ? file.original : pending.get(id))
    return next
  }
  return { load, save, scan, original, copy, read, locate, extensions, close: () => db.close() }
}
module.exports = { openLibrary }
