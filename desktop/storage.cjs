'use strict'

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { inside, directoryAt } = require('./generation/weights/files.cjs')
const { prepare, same } = require('./models/locations.cjs')

// Only the Windows installation/portable app slot has a writable resource
// root. Never put mutable data in a bundle, AppImage or developer checkout.
function resourceRoot(profile, install, windows) {
  const root = path.dirname(install)
  if (!windows || root.startsWith('\\\\') || path.basename(install).toLowerCase() !== 'app' ||
      inside(root, profile) || inside(profile, root) || same(root, path.parse(root).root) ||
      ['', 'Desktop', 'Documents', 'Downloads', 'Pictures', 'Music', 'Videos'].some(name => same(root, path.join(os.homedir(), name))))
    return profile
  return root
}

async function storageLayout(profile, install, windows) {
  const root = resourceRoot(profile, install, windows)
  if (root !== profile) {
    try {
      if (await directoryAt(install)) {
        const cache = path.join(root, 'cache')
        await prepare(cache)
        await prepare(path.join(root, 'engines'))
        return { root, cache }
      }
    } catch {} // Read-only package or redirected resource folder.
  }
  // Avoid Chromium's own "Cache" on case-insensitive volumes.
  const cache = path.join(profile, 'asset-cache')
  try {
    fs.mkdirSync(cache, { recursive: true })
    if (await directoryAt(cache)) return { root: profile, cache }
  } catch {}
  return { root: profile, cache: profile }
}

// Inspect only catalogue filenames. No recursive size calculation in shared
// libraries and no weight hashing just for opening Settings.
async function storageUsage(locations, generation) {
  const { entries } = require('./generation/weights/files.cjs')
  const { catalogs } = require('./models/locations.cjs')
  const { profile, paths, layout } = locations
  const size = async kind => {
    const seen = new Set()
    let bytes = 0
    for (const row of catalogs[kind]) {
      const fallback = kind === 'diffusion' && locations.fallback
      const { choices, managed } = await entries(paths[kind], fallback, row, null, locations.policy(kind))
      for (const file of [...choices, managed.file, managed.partial]) {
        if (!file || seen.has(file.stamp)) continue
        seen.add(file.stamp)
        bytes += file.bytes
      }
    }
    return bytes
  }
  const [models, diffusion, engines, cache] = await Promise.all([
    size('models'), size('diffusion'), generation.previousEngines(),
    layout.cache === profile ? 0 : oldCache(profile, false),
  ])
  return { models, diffusion, engines, cache, profile }
}

async function oldCache(profile, clear) {
  const { privateCache } = require('./uninstall/cache.cjs')
  let failed = false
  const bytes = await privateCache(profile, clear, async task => {
    try { await task() } catch { failed = true }
  }, true)
  if (clear && failed) throw Error(require('./locale.cjs').tr('部分旧缓存未能清理'))
  return bytes
}

module.exports = { resourceRoot, storageLayout, storageUsage, oldCache }
