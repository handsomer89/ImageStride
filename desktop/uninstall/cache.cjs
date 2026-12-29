'use strict'

const fs = require('node:fs')
const { join } = require('node:path')
const { createHash } = require('node:crypto')
const { parseLine } = require('../diagnostics/schema.cjs')
const { names, discard, discardJSON, header } = require('./files.cjs')

// Electron clearCache() can remove an entire directory. Only discard
// individual cache entries with a recognized name and file header.
function chromium(profile) {
  for (const folder of ['GPUCache', 'DawnGraphiteCache', 'DawnWebGPUCache', 'GrShaderCache', 'ShaderCache']) {
    const dir = join(profile, folder)
    for (const name of names(dir)) {
      const file = join(dir, name)
      if (name === 'index' || /^data_[0-3]$/.test(name))
        discard(file, () => header(file, 4).toString('hex') === (name === 'index' ? 'c3ca03c1' : 'c3ca04c1'))
    }
  }
  for (const folder of ['Cache/Cache_Data', 'Code Cache/js', 'Code Cache/wasm', 'Shared Dictionary/cache']) {
    const dir = join(profile, folder)
    for (const name of names(dir)) {
      const file = join(dir, name)
      if (name === 'index' || /^[0-9a-f]{16}_[01]$/.test(name))
        discard(file, () => header(file, 8).toString('hex') === '305c72a71b6dfbfc')
    }
    const index = join(dir, 'index-dir', 'the-real-index')
    discard(index, () => header(index, 16).toString('hex', 8) === '6f79207265746e65')
  }
  const dir = join(profile, 'Code Cache', 'electron-preload')
  for (const name of names(dir)) {
    const file = join(dir, name)
    if (/^[a-f0-9]{64}-[a-f0-9]{64}\.cache$/i.test(name))
      discard(file, () => header(file, 4).toString() === 'EPC1')
  }
}

function cache(profile) {
  for (const name of ['last-raw-v1.cache', 'last-raw-v1.cache.part']) {
    const file = join(profile, name)
    discard(file, info => info.size <= 128n * 1024n ** 2n &&
      header(file, 48).toString('hex', 32) === '89504e470d0a1a0a0000000d49484452')
  }
  for (let i = 0; i < 4; i++) {
    const file = join(profile, 'diagnostics', 'events-' + i + '.jsonl')
    discard(file, info => info.size <= 1024n ** 2n &&
      fs.readFileSync(file, 'utf8').trimEnd().split('\n').every(parseLine))
  }
  discardJSON(join(profile, 'vision-backends-v1.json'), rows => Array.isArray(rows) && rows.length > 0 &&
    rows.every(row => /^[a-f0-9]{64}$/.test(row?.key) && typeof row.failed === 'boolean' &&
      Array.isArray(row.warm) && Array.isArray(row.cold)))
  const hub = join(profile, 'hub')
  for (const name of names(hub)) {
    // Even a public WebP preview can have been imported as an original.
    const key = /^([a-f0-9]{64})\.(?:preview\.json|islook|isflow|isidx)$/.exec(name)
    if (!key) continue
    const file = join(hub, name)
    discard(file, info => info.size <= 16n * 1024n ** 2n &&
      createHash('sha256').update(fs.readFileSync(file)).digest('hex') === key[1])
  }
  chromium(profile)
}

module.exports = { cache }
