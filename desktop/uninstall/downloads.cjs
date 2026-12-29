'use strict'

const { createHash } = require('node:crypto')
const { join } = require('node:path')
const { version, targets } = require('../ai/cuda/assets.json')
const { packs } = require('../generation/engine-catalog.cjs')
const { header, inspect, names, removeEmpty, stamp } = require('./files.cjs')
const prefixes = require('./download-prefixes.json')

// The old downloaders have no receipts. For incomplete files only, match
// SHA-256 of the first 4096 bytes, indexed by the full asset's SHA-256.
// DLL hashes refer to the extracted files, not the compressed NuGet streams.
function checkpoint(file, row) {
  const info = inspect(file)
  if (!info || info.size < 4096n || info.size >= row.bytes) return row
  const digest = createHash('sha256').update(header(file, 4096)).digest('hex')
  if (digest === prefixes[row.sha256])
    return { partial: true, bytes: Number(info.size), stamp: stamp(info) }
  return row
}

async function downloads(profile, attempt, discardAsset, legacy = false) {
  async function clear(dir, entries) {
    let removed = false
    for (const [name, row, staged] of entries) await attempt(async () => {
      const file = join(dir, name)
      if (await discardAsset(file, staged ? checkpoint(file, row) : row)) removed = true
    })
    if (removed) removeEmpty(dir)
  }

  const cuda = 'vision-ort-' + version + '-win32-x64'
  const libraries = Object.entries(targets.win32.files)
  const staged = [['runtime.nupkg', targets.win32], ...libraries].map(([file, row]) => [file, row, true])
  const home = join(profile, 'engines')
  for (const directory of legacy ? [profile, home] : [home]) {
    await attempt(() => clear(join(directory, cuda), libraries))
    for (const name of names(directory)) {
      if (!name.startsWith(cuda) || !/^\.tmp-[A-Za-z0-9]{6}$/.test(name.slice(cuda.length))) continue
      await attempt(() => clear(join(directory, name), staged))
    }
  }

  const dir = join(home, 'downloads')
  const entries = []
  for (const name of names(dir)) {
    // An interrupted offline import has an additional randomUUID suffix.
    const part = name.replace(/\.[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/, '')
    for (const pack of packs) {
      if (name === pack.file) entries.push([name, pack])
      if (part === '.' + pack.file + '.part') entries.push([name, pack, true])
    }
  }
  await clear(dir, entries)
}

module.exports = { downloads }
