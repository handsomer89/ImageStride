'use strict'

const fs = require('node:fs')
const { join } = require('node:path')
const { createHash } = require('node:crypto')
const { parseLine } = require('../diagnostics/schema.cjs')
const { fileLimit } = require('../diagnostics/storage.cjs')
const { names, discard, discardJSON, header, removeEmpty } = require('./files.cjs')

const writeSuffix = /\.[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}\.tmp$/

// torch._inductor.codecache.code_hash uses the first 51 base32 characters.
function torchSource(file, key) {
  const code = fs.readFileSync(file)
  if (!code.includes('torch._inductor')) return false
  const digest = createHash('sha256').update(code).digest()
  const bits = [...digest].map(byte => byte.toString(2).padStart(8, '0')).join('')
  return bits.match(/.{5}/g).every((part, i) =>
    key[i + 1] === 'abcdefghijklmnopqrstuvwxyz234567'[parseInt(part, 2)])
}

function torchCache(dir) {
  for (const bucket of names(dir)) {
    if (!/^(?:locks|[a-z2-7]{2})$/.test(bucket)) continue
    const folder = join(dir, bucket)
    for (const key of names(folder)) {
      const file = join(folder, key)
      if (bucket === 'locks') {
        if (/^c[a-z2-7]{51}\.lock$/.test(key)) discard(file, info => !info.size)
      } else if (key.slice(1, 3) === bucket && /^c[a-z2-7]{51}\.py$/.test(key)) {
        discard(file, info => info.size <= 16n * 1024n ** 2n && torchSource(file, key))
      }
    }
    removeEmpty(folder)
  }
  removeEmpty(dir)
}

// Generation passes pixels over pipes. Only empty input folders and the
// worker's PyTorch code cache belong here. Never walk user image folders.
function workerCache(session) {
  for (const name of names(session)) {
    const dir = join(session, name)
    if (name === 'input') removeEmpty(dir)
    else if (/^torchinductor_.+$/.test(name)) torchCache(dir)
  }
  removeEmpty(session)
}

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

async function cache(profile, attempt) {
  for (const name of ['last-raw-v1.cache', 'last-raw-v1.cache.part']) {
    const file = join(profile, name)
    await attempt(() => discard(file, info => info.size <= 128n * 1024n ** 2n &&
      header(file, 48).toString('hex', 32) === '89504e470d0a1a0a0000000d49484452'))
  }
  for (let i = 0; i < 4; i++) {
    const file = join(profile, 'diagnostics', 'events-' + i + '.jsonl')
    await attempt(() => discard(file, info => info.size <= fileLimit &&
      (!info.size || fs.readFileSync(file, 'utf8').trimEnd().split('\n').every(parseLine))))
  }
  await attempt(() => removeEmpty(join(profile, 'diagnostics')))
  await attempt(async () => {
    const work = join(profile, 'generation-temp')
    for (const name of names(work)) {
      if (/^session-[a-zA-Z0-9]{6}$/.test(name)) await attempt(() => workerCache(join(work, name)))
    }
    removeEmpty(work)
  })
  for (const name of names(profile)) {
    if (name.replace(writeSuffix, '') !== 'vision-backends-v1.json') continue
    await attempt(() => discardJSON(join(profile, name), rows => Array.isArray(rows) && rows.length > 0 &&
      rows.every(row => /^[a-f0-9]{64}$/.test(row?.key) && typeof row.failed === 'boolean' &&
        Array.isArray(row.warm) && Array.isArray(row.cold))))
  }
  await attempt(() => chromium(profile))
  const hub = join(profile, 'hub')
  for (const name of names(hub)) {
    // Even a public WebP preview can have been imported as an original.
    const key = /^([a-f0-9]{64})\.(?:preview\.json|islook|isflow|isidx)$/.exec(name.replace(writeSuffix, ''))
    if (!key) continue
    const file = join(hub, name)
    await attempt(() => discard(file, info => info.size <= 16n * 1024n ** 2n &&
      createHash('sha256').update(fs.readFileSync(file)).digest('hex') === key[1]))
  }
}

module.exports = { cache }
