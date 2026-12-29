'use strict'

const fs = require('node:fs')
const path = require('node:path')
const { createHash, randomUUID } = require('node:crypto')
const { sampleBytes } = require('../originals/sample.cjs')
const { isPng } = require('../exports.cjs')

function digest(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

function check(bytes, id) {
  const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (!isPng(data) || digest(data) !== id) throw Error('项目生成图片不完整')
  return data
}

// Old adoptions are ordinary PNGs in the private profile. Never read a
// project-supplied arbitrary path during migration or remove the old original.
function legacyPNG(profile, original, sample) {
  if (!original || !/[\\/]generated[\\/]ImageStride-\d{4}-\d\d-\d\d-[a-f0-9]{8}-[a-f0-9]{3}\.png$/i.test(original)) return
  // An exported copy can have the same name in another "generated" folder.
  // A relocated profile keeps its ImageStride directory name across systems.
  const source = path.win32.dirname(path.win32.dirname(original))
  if (path.relative(profile, source) && path.win32.basename(source).toLowerCase() !== 'imagestride') return
  const folder = path.join(profile, 'generated')
  const file = path.join(folder, path.win32.basename(original))
  if (!fs.lstatSync(folder).isDirectory()) throw Error('生成图片目录不可用')
  const info = fs.lstatSync(file)
  if (!info.isFile() || info.nlink !== 1 || info.size > 300 * 1024 * 1024) throw Error('生成图片不可用')
  const bytes = fs.readFileSync(file)
  const actual = sampleBytes(bytes)
  if (!isPng(bytes) || (sample ? actual.digest !== sample.digest || actual.size !== sample.size : original !== file))
    throw Error('生成图片校验失败')
  return bytes
}

function generatedPhotos(db, pending, copies) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS project_png_v1(
      digest TEXT PRIMARY KEY, png BLOB NOT NULL CHECK(length(png) BETWEEN 45 AND 314572800)
    );
    CREATE TABLE IF NOT EXISTS project_generated_v1(
      id TEXT PRIMARY KEY REFERENCES photos ON DELETE CASCADE, digest TEXT NOT NULL REFERENCES project_png_v1
    );
  `)
  const add = db.prepare('INSERT OR IGNORE INTO project_png_v1 VALUES(?,?)')
  const link = db.prepare('INSERT INTO project_generated_v1 VALUES(?,?)')
  const source = db.prepare('SELECT digest FROM project_generated_v1 WHERE id=?')
  const get = db.prepare('SELECT png FROM project_png_v1 WHERE digest=?')
  function store(id, bytes) {
    const hash = digest(bytes)
    add.run(hash, bytes)
    link.run(id, hash)
  }
  return {
    store,
    adopt(bytes) {
      const id = randomUUID()
      pending.set(id, { png: bytes, original: null })
      return { id, name: 'ImageStride-' + new Date().toISOString().slice(0, 10) + '-' + id.slice(0, 12) + '.png', raw: false }
    },
    read(id) {
      const row = pending.get(id)
      if (row?.png) return row.png
      const hash = source.get(id)?.digest ?? (copies.has(id) && source.get(copies.get(id))?.digest)
      if (hash) return check(get.get(hash).png, hash)
    },
    insert(id, entry) {
      if (entry?.png) store(id, entry.png)
      else if (copies.has(id)) {
        const row = source.get(copies.get(id))
        if (row) link.run(id, row.digest)
      }
    },
    collect() {
      db.exec('DELETE FROM project_png_v1 WHERE digest NOT IN (SELECT digest FROM project_generated_v1)')
    },
  }
}
module.exports = { generatedPhotos, legacyPNG, digest, check }
