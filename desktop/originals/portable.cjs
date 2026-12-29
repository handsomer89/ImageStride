'use strict'

const path = require('node:path')
const fs = require('node:fs')
const { localPath, pathStyle } = require('./relocate.cjs')
const { sampleFileSync, unchanged } = require('./sample.cjs')

// The stored link is always slash-separated, even when written on Windows.
// Do not let a foreign drive, UNC name, or embedded traversal change the
// meaning of a component when opening a project on another OS.
function relativePath(filename, original, platform) {
  if (!localPath(original, platform)) return null
  const relative = path.relative(path.dirname(filename), original)
  return relative && !path.isAbsolute(relative) ? relative.split(path.sep).join('/') : null
}

function resolveLink(filename, original, relative) {
  const style = pathStyle(original)
  if (!style || !relative || typeof relative !== 'string' || relative.includes('\\')) return
  const parts = relative.split('/')
  let base = path.dirname(filename)
  let index = 0
  while (parts[index] === '..') {
    const parent = path.dirname(base)
    if (parent === base) return
    base = parent
    ++index
  }
  const names = parts.slice(index)
  if (!names.length || names.some(part => !part || part === '.' || part === '..' || part.includes(':'))) return
  // Only accept the actual suffix of the original, never a display name
  // (a virtual copy can have a completely different name).
  const tail = style.normalize(original).split(style.sep).slice(-names.length)
  if (tail.join('/') !== names.join('/')) return
  const file = path.join(base, ...names)
  return localPath(file) ? file : undefined
}

// Most backups have a single plain path. A backup of a backup can also
// retain its earlier candidates. Keep disk probes bounded for offline files.
const backupLimit = 8
function localFallbacks({ fallback, fallbackPlatform, original }, style) {
  if (fallbackPlatform !== process.platform || typeof fallback !== 'string' || !style) return []
  let paths = [fallback]
  if (fallback.startsWith('[')) {
    try { paths = JSON.parse(fallback) } catch { return [] }
    if (!Array.isArray(paths) || paths.length > backupLimit) return []
  }
  const name = style.basename(original)
  return paths.filter(file => localPath(file) && path.basename(file) === name)
}

function originalPaths(db, filename, extensions) {
  db.exec(`CREATE TABLE IF NOT EXISTS original_paths_v1(
    id TEXT PRIMARY KEY REFERENCES photos(id) ON DELETE CASCADE,
    relative TEXT, fallback TEXT, platform TEXT
  )`)
  const set = db.prepare('INSERT OR REPLACE INTO original_paths_v1 VALUES(?,?,?,?)')
  const remove = db.prepare('DELETE FROM original_paths_v1 WHERE id=?')
  const clone = db.prepare('INSERT INTO original_paths_v1 SELECT ?,relative,fallback,platform FROM original_paths_v1 WHERE id=?')
  const get = db.prepare(`SELECT p.original,o.platform,s.size,s.digest,r.relative,r.fallback,r.platform AS fallbackPlatform
    FROM photos p JOIN original_samples_v1 s USING(id)
    LEFT JOIN original_platform_v1 o USING(id) LEFT JOIN original_paths_v1 r USING(id) WHERE id=?`)
  const cache = new Map()

  function register(id, file, sourceId, platform) {
    if (sourceId && clone.run(id, sourceId).changes) return
    const relative = relativePath(filename, file, platform)
    if (relative) set.run(id, relative, null, null)
    else remove.run(id)
  }

  function verify(file, row) {
    try {
      // Same-size rewrites can share a filesystem tick (up to two seconds
      // on FAT). Only reuse samples first taken after that tick elapsed.
      const cutoff = BigInt(Date.now() - 2000) * 1_000_000n
      const info = fs.lstatSync(file, { bigint: true })
      if (!info.isFile() || info.nlink !== 1n || info.size !== BigInt(row.size)) return
      // Reject links/junctions in ancestor directories too.
      if (path.relative(fs.realpathSync.native(file), file)) return
      const cached = cache.get(file)
      const stable = info.ino !== 0n && info.mtimeNs < cutoff && info.ctimeNs < cutoff
      if (stable && cached && unchanged(cached.info, info)) return cached.digest === row.digest ? info : undefined
      cache.delete(file)
      const { digest } = sampleFileSync(file, info)
      if (digest !== row.digest) return
      if (!stable) return info
      if (cache.size >= 512) cache.delete(cache.keys().next().value)
      cache.set(file, { info, digest })
      return info
    } catch {
      // Missing drives, unreadable files and stale links must not prevent
      // other photos in this project from opening.
      return
    }
  }

  // Resolve one requested photo only. A path without a trusted sample is
  // retained for manual relocation, never enrolled from a name match.
  function resolve(id) {
    const row = get.get(id)
    const style = pathStyle(row?.original)
    if (!style || !extensions.includes(style.extname(row.original).slice(1).toLowerCase())) return
    const names = new Set([resolveLink(filename, row.original, row.relative)])
    if (localPath(row.original, row.platform)) names.add(row.original)
    for (const file of names) {
      const info = file && verify(file, row)
      if (info) return { file, info }
    }
    for (const file of localFallbacks(row, style)) {
      const info = !names.has(file) && verify(file, row)
      if (info) return { file, info }
    }
  }
  return { register, resolve, set }
}

// A backup retains the portable folder layout, plus the old project-relative
// location as an extra candidate. This works when the source project and its
// originals have already moved since import. Do not probe the originals.
function buildOriginalPaths(db, filename, sourceFilename) {
  const { set } = originalPaths(db, filename)
  const rows = db.prepare(`SELECT p.id,p.original,o.platform,r.relative,r.fallback,r.platform AS fallbackPlatform
    FROM photos p JOIN original_samples_v1 s USING(id)
    LEFT JOIN original_platform_v1 o USING(id) LEFT JOIN original_paths_v1 r USING(id)`).all()
  const standalone = !db.isTransaction
  if (standalone) db.exec('BEGIN IMMEDIATE')
  try {
    for (const row of rows) {
      const { id, original, platform, relative } = row
      const fallback = sourceFilename && resolveLink(sourceFilename, original, relative)
      if (fallback && fallback !== original) {
        // The first location may still hold all originals. Keep it first,
        // then the latest source directories in case the photos moved again.
        const [first, ...older] = localFallbacks(row, pathStyle(original))
        const paths = [...new Set([first ?? fallback, fallback, ...older])].slice(0, backupLimit)
        set.run(id, relative, paths.length === 1 ? fallback : JSON.stringify(paths), process.platform)
      } else if (!sourceFilename || !relative) {
        const link = relativePath(filename, original, platform)
        if (link) set.run(id, link, null, null)
      }
    }
    if (standalone) db.exec('COMMIT')
  } catch (error) {
    if (standalone && db.isTransaction) db.exec('ROLLBACK')
    throw error
  }
}

module.exports = { originalPaths, buildOriginalPaths }
