// A test may close and reopen Electron several times. Reclaim only its own
// disposable files once the test script, including any report writers, is done.
import { createHash, randomUUID } from 'node:crypto'
import {
  createReadStream,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const local = fileURLToPath(new URL('../../.local', import.meta.url))
const caches = [
  'GPUCache',
  'GrShaderCache',
  'ShaderCache',
  'DawnGraphiteCache',
  'DawnWebGPUCache',
  'Cache/Cache_Data',
  'Code Cache/electron-preload',
  'Code Cache/js',
  'Code Cache/wasm',
]
const cacheEntry = /^(?:index|data_[0-3]|f_[a-f0-9]{6}|[a-f0-9]{16}_[01]|[a-f0-9]{64}-[a-f0-9]{64}\.cache)$/i
const stat = (path) => lstatSync(path, { throwIfNoEntry: false, bigint: true })
const regular = (s) => s?.isFile() && s.nlink === 1n
const same = (a, b) => a.dev === b.dev && a.ino === b.ino
const unchanged = (a, b) =>
  regular(b) && same(a, b) && a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs

// Reject links and junctions at every step, even if they point back into .local.
function directory(path) {
  const parts = relative(local, path).split(sep)
  if (!parts.every((part) => /^[a-zA-Z0-9][a-zA-Z0-9_. -]*$/.test(part))) return false
  let current = local
  if (!stat(current)?.isDirectory()) return false
  for (const part of parts) {
    current = join(current, part)
    if (!stat(current)?.isDirectory()) return false
  }
  return relative(realpathSync.native(path), path) === ''
}

export async function digest(path) {
  const hash = createHash('sha256')
  for await (const bytes of createReadStream(path)) hash.update(bytes)
  return hash.digest('hex')
}

function clearBrowserCaches(profile) {
  // No recursive directory removals. Preserve local storage, reports, exported
  // images and any unknown entries even when they sit inside a cache folder.
  for (const cache of caches) {
    const dir = join(profile, cache)
    if (!directory(dir)) continue
    for (const file of readdirSync(dir)) {
      const path = join(dir, file)
      if (cacheEntry.test(file) && regular(stat(path))) unlinkSync(path)
    }
  }
}

async function clearDuplicates(profile, source, models) {
  // ai.mjs moves its verified imports aside to test reopening entirely offline.
  for (const name of ['models', 'offline-models']) {
    const dir = join(profile, name)
    if (!directory(dir)) continue
    for (const { file, sha256, bytes } of models) {
      if (basename(file) !== file) continue
      const path = join(dir, file)
      const src = join(source, file)
      const copy = stat(path)
      if (!regular(copy) || copy.size !== BigInt(bytes)) continue
      const original = stat(src)
      if (!regular(original) || original.size !== copy.size) continue
      if (same(original, copy)) continue
      if ((await digest(src)) !== sha256 || (await digest(path)) !== sha256) continue
      if (!directory(dir)) continue
      if (unchanged(original, stat(src)) && unchanged(copy, stat(path))) unlinkSync(path)
    }
  }
}

export function fixtureCleanup(models, lifecycle = process) {
  const owned = new Map()
  function prepare(profile, cache) {
    profile = resolve(profile)
    const parent = dirname(profile)
    if (!directory(parent)) throw Error('测试目录必须在仓库 .local 下且不含链接')
    const created = mkdirSync(profile, { recursive: true })
    if (!directory(profile)) throw Error('测试资料库目录无效')
    const dest = join(profile, 'models')
    mkdirSync(dest, { recursive: true })
    if (!directory(dest)) throw Error('测试模型目录无效')
    if (
      created &&
      dirname(parent) === local &&
      /-[a-zA-Z0-9]{6}$/.test(parent) &&
      basename(profile) === 'profile'
    ) {
      const marker = join(profile, '.imagestride-test')
      const token = randomUUID()
      writeFileSync(marker, token, { flag: 'wx' })
      owned.set(profile, { source: resolve(cache), marker, token, id: stat(profile), children: [] })
    }
    return dest
  }
  function watchFixture(profile, child) {
    owned.get(resolve(profile))?.children.push(child)
  }
  lifecycle.once('beforeExit', async () => {
    for (const [profile, { children, marker, token, source, id }] of owned) {
      try {
        if (!children.length || children.some((p) => p.exitCode == null && p.signalCode == null)) continue
        if (!directory(profile) || !same(id, stat(profile))) continue
        const info = stat(marker)
        if (!regular(info) || info.size !== BigInt(token.length) || readFileSync(marker, 'utf8') !== token)
          continue
        clearBrowserCaches(profile)
        await clearDuplicates(profile, source, models)
      } catch (e) {
        // A locked file or interrupted run should leave diagnostics intact.
        console.warn('部分测试缓存已保留', e.message)
      }
    }
    owned.clear()
  })
  return { prepare, watchFixture }
}
