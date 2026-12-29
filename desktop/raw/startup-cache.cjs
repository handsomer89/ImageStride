'use strict'

const fs = require('node:fs/promises')
const { join } = require('node:path')
const { createHash } = require('node:crypto')
const { setImmediate } = require('node:timers/promises')
const { pngKey } = require('./variant.cjs')
const { sampleFile } = require('../originals/sample.cjs')

// One optional, local, unedited PNG. No original paths, EXIF or edit payloads
// are stored in the file. Bump the key if the full-resolution pipeline changes.
function sourceKey(owner, file, info, variant) {
  return JSON.stringify([
    'ImageStride-raw-v3',
    pngKey(variant),
    owner,
    file,
    info.dev,
    info.ino,
    info.size,
    info.mtimeMs,
    info.ctimeMs,
  ])
}

// Only the exact display encoding emitted by decode.cjs is eligible.
// Never serialize a transferred linear buffer, even under a mistaken tag.
function displayPng(data) {
  return Buffer.isBuffer(data) && data.length > 45 &&
    data.toString('hex', 0, 8) === '89504e470d0a1a0a' &&
    data.toString('ascii', 12, 16) === 'IHDR' && data[24] === 8 &&
    (data[25] === 0 || data[25] === 2) && data.toString('ascii', 37, 41) === 'sRGB' && data[41] === 0
}

const header = 32
async function inspect(file) {
  return fs.lstat(file).catch((error) => {
    if (error.code !== 'ENOENT') throw error
  })
}
async function mark(file) {
  try {
    await fs.writeFile(file, '', { flag: 'wx', mode: 0o600 })
  } catch (error) {
    if (error.code !== 'EEXIST' || !(await inspect(file))?.isFile()) throw error
  }
}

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

function createRawCache(directory, compact, profile = directory) {
  const path = join(directory, 'last-raw-v1.cache')
  const staging = path + '.part'
  // Before the cache directory was split out, the full PNG lived beside
  // the preference. Never read it from there, but honour an explicit clear.
  const legacy = join(profile, 'last-raw-v1.cache')
  const files = [...new Set([path, legacy])]
  const partials = files.map(file => file + '.part')
  const disabled = join(profile, 'last-raw-v1.cache.off')
  const optedIn = join(profile, 'last-raw-v1.cache.on')
  const limitMiB = compact ? 96 : 128
  const limit = limitMiB * 1024 * 1024
  let enabled = false
  let hit
  async function clear() {
    hit = undefined
    await Promise.all([...files, ...partials].map((entry) => fs.rm(entry, { force: true })))
  }
  let pending = (async () => {
    await Promise.all(partials.map(entry => fs.rm(entry, { force: true })))
    // Old versions only recorded an explicit opt-out. Neither a missing .off
    // nor a previous PNG proves consent to store another full photo.
    if (await inspect(disabled)) return clear()
    enabled = !!(await inspect(optedIn))?.isFile()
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
          // Write the veto first so an interrupted change fails closed and
          // old builds also respect the setting.
          await mark(disabled)
          enabled = false
          await fs.rm(optedIn, { force: true })
          await clear()
        } else if (value === true) {
          await mark(optedIn)
          await fs.rm(disabled, { force: true })
          enabled = true
        } else if (value !== undefined) throw Error('无效的 RAW 缓存设置')
        if (!enabled) {
          for (const file of files) if (await inspect(file)) return { enabled, limitMiB, retained: true }
        }
        return { enabled, limitMiB }
      })
    },
    discard() {
      return enqueue(() => enabled && clear()).catch(() => {})
    },
    load(owner, file, info, variant) {
      return enqueue(async () => {
        if (!enabled) return
        try {
          const key = sourceKey(owner, file, info, variant)
          const entry = await fs.lstat(path)
          if (!entry.isFile() || entry.size <= header || entry.size > limit) throw Error()
          const data = await fs.readFile(path)
          const png = data.subarray(header)
          if (variant && !displayPng(png)) throw Error()
          const expected = await digest(key, file, png)
          if (data.length !== entry.size || !expected.equals(data.subarray(0, header)) ||
            key !== sourceKey(owner, file, await fs.stat(file), variant)) throw Error()
          hit = key
          return png
        } catch {
          await clear().catch(() => {})
        }
      })
    },
    // Store only at ordinary shutdown. Rapid browsing never spools a gallery to disk.
    save(owner, file, info, png, variant) {
      return enqueue(async () => {
        if (!enabled) return
        const key = sourceKey(owner, file, info, variant)
        if (hit === key) return
        await clear()
        if (!png.length || png.length + header > limit || (variant && !displayPng(png))) return
        const checksum = await digest(key, file, png)
        if (key !== sourceKey(owner, file, await fs.stat(file), variant)) return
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
