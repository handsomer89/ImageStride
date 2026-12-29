'use strict'

const fs = require('node:fs')
const { join, extname } = require('node:path')
const { rawExtensions } = require('../raw/extensions.cjs')
const { names, inspect, removeEmpty } = require('./files.cjs')

const protectedTypes = new Set([...rawExtensions, 'jpg', 'jpeg', 'png', 'webp', 'avif', 'heic', 'heif',
  'tif', 'tiff', 'bmp', 'gif', 'psd', 'onnx', 'safetensors', 'gguf', 'task', 'sqlite', 'sqlite3'])

// Preserve the document, its open-session lock and any SQLite recovery files.
const projectFile = /\.isproject(?:\.lock)?(?:-journal|-wal|-shm)?$/i
const writeSuffix = /\.[a-f0-9-]{36}\.tmp$/
const hubKey = /^(?:[0-9a-f]{64}\.(?:preview\.json|islook|isflow|isidx)|[a-z0-9_-]+-(?:presets|workflows|models)-index\.(?:json|isidx))$/

// These trees contain disposable application output only. Do not follow
// redirects, enter project directories or delete imported/exported images.
function disposable(dir, visit, prune) {
  if (!inspect(dir, true)) return
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = join(dir, entry.name)
    if (entry.isDirectory()) disposable(file, visit, prune)
    else if (entry.isFile() && !projectFile.test(entry.name) &&
        !protectedTypes.has(extname(entry.name).slice(1).toLowerCase())) visit(file)
  }
  prune(dir)
}

function clearTree(dir) {
  disposable(dir, file => {
    if (inspect(file)) fs.unlinkSync(file)
  }, removeEmpty)
}

// Settings and uninstall use exactly the same file list. No cache content
// reads or walks of arbitrary folders. Projects and RAW opt-in stay separate.
async function privateCache(profile, clear, attempt, legacy = false) {
  let bytes = 0
  function visit(file) {
    const info = inspect(file)
    if (!info) return
    bytes += Number(info.size)
    if (clear) fs.unlinkSync(file)
  }
  const prune = dir => { if (clear) removeEmpty(dir) }
  for (const name of ['last-raw-v1.cache', 'last-raw-v1.cache.part'])
    await attempt(() => visit(join(profile, name)))
  const logs = join(profile, 'diagnostics')
  for (let i = 0; i < 4; i++) await attempt(() => visit(join(logs, 'events-' + i + '.jsonl')))
  await attempt(() => prune(logs))
  await attempt(async () => {
    const work = join(profile, 'generation-temp')
    for (const name of names(work)) {
      if (/^session-[a-zA-Z0-9]{6}$/.test(name)) await attempt(() => disposable(join(work, name), visit, prune))
    }
    prune(work)
  })
  for (const name of names(profile)) {
    if (name.replace(writeSuffix, '') === 'vision-backends-v1.json') await attempt(() => visit(join(profile, name)))
  }
  // Old releases mixed shared-library resources with preferences and
  // counters. Only the new hub cache has a dedicated directory.
  const hub = join(profile, 'hub')
  await attempt(() => {
    if (!legacy) return disposable(hub, visit, prune)
    for (const name of names(hub)) {
      if (hubKey.test(name.replace(writeSuffix, ''))) visit(join(hub, name))
    }
  })
  return bytes
}

async function cache(profile, attempt) {
  await privateCache(profile, true, attempt, true)
  for (const name of ['GPUCache', 'DawnGraphiteCache', 'DawnWebGPUCache', 'GrShaderCache',
    'ShaderCache', 'Cache', 'Code Cache', 'Shared Dictionary/cache'])
    await attempt(() => clearTree(join(profile, name)))
}

module.exports = { cache, privateCache, clearTree }
