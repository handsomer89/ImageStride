'use strict'

const fs = require('node:fs/promises')
const { join } = require('node:path')
const { createHash } = require('node:crypto')
const { setImmediate } = require('node:timers/promises')
const { sampleFile } = require('../originals/sample.cjs')

// One optional, local, unedited PNG. No original paths, EXIF or edit payloads
// are stored in the file. Bump the key if the full-resolution pipeline changes.
function sourceKey(owner, file, info) {
  return JSON.stringify([
    'ImageStride-raw-v2-native-0.22.3-wasm-0.22.1',
    owner,
    file,
    info.dev,
    info.ino,
    info.size,
    info.mtimeMs,
    info.ctimeMs,
  ])
}

const header = 32
async function digest(key, file, bytes) {
  const sample = await sampleFile(file)
  const hash = createHash('sha256').update(key).update(sample.digest)
  // Yield between chunks so a large photo doesn't stall the main process.
  const block = 4 * 1024 * 1024
  for (let i = 0; i < bytes.length; i += block) {
    hash.update(bytes.subarray(i, i + block))
    await setImmediate()
  }
  return hash.digest()
}

function createRawCache(directory, compact) {
  const path = join(directory, 'last-raw-v1.cache')
  const staging = path + '.part'
  const disabled = path + '.off'
  const limitMiB = compact ? 96 : 128
  const limit = limitMiB * 1024 * 1024
  let enabled = false
  let hit
  async function clear() {
    hit = undefined
    await Promise.all([path, staging].map((entry) => fs.rm(entry, { force: true })))
  }
  let pending = (async () => {
    await fs.rm(staging, { force: true })
    enabled = await fs.stat(disabled).then(() => false, (err) => err.code === 'ENOENT')
    if (!enabled) await clear()
  })().catch(() => {})
  function enqueue(operation) {
    const task = pending.then(operation)
    pending = task.catch(() => {})
    return task
  }
  return {
    configure(value) {
      return enqueue(async () => {
        if (value === false) {
          enabled = false
          await clear()
          await fs.writeFile(disabled, '', { flag: 'wx' }).catch((error) => {
            if (error.code !== 'EEXIST') throw error
          })
        } else if (value === true) {
          await fs.rm(disabled, { force: true })
          enabled = true
        } else if (value !== undefined) throw Error('无效的 RAW 缓存设置')
        return { enabled, limitMiB }
      })
    },
    discard() {
      return enqueue(clear).catch(() => {})
    },
    load(owner, file, info) {
      return enqueue(async () => {
        if (!enabled) return
        const key = sourceKey(owner, file, info)
        try {
          const entry = await fs.lstat(path)
          if (!entry.isFile() || entry.size <= header || entry.size > limit) throw Error()
          const data = await fs.readFile(path)
          const png = data.subarray(header)
          const expected = await digest(key, file, png)
          if (data.length !== entry.size || !expected.equals(data.subarray(0, header)) ||
            key !== sourceKey(owner, file, await fs.stat(file))) throw Error()
          hit = key
          return png
        } catch {
          await clear().catch(() => {})
        }
      })
    },
    // Store only at ordinary shutdown. Rapid browsing never spools a gallery to disk.
    save(owner, file, info, png) {
      return enqueue(async () => {
        if (!enabled) return
        const key = sourceKey(owner, file, info)
        if (hit === key) return
        await clear()
        if (!png.length || png.length + header > limit) return
        const checksum = await digest(key, file, png)
        if (key !== sourceKey(owner, file, await fs.stat(file))) return
        try {
          const out = await fs.open(staging, 'wx', 0o600)
          try {
            await out.writeFile(checksum)
            await out.writeFile(png)
          } finally {
            await out.close()
          }
          await fs.rename(staging, path)
          hit = key
        } finally {
          await fs.rm(staging, { force: true })
        }
      }).catch(() => {}) // An unavailable cache must never prevent saving the project or quitting.
    },
    idle: () => pending,
  }
}

module.exports = { createRawCache }
