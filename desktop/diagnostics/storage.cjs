'use strict'

const fs = require('node:fs/promises')
const { constants } = require('node:fs')
const { join } = require('node:path')
const { setImmediate: yieldToUI } = require('node:timers/promises')
const { parseLine } = require('./schema.cjs')

// Only the primary instance writes these four fixed names. No directory
// walks, atomic rewrites of old records, or open handles between batches.
const fileLimit = 1024 ** 2
function logStore(profile, limit = fileLimit) {
  const root = join(profile, 'diagnostics')
  const files = Array.from({ length: 4 }, (_, i) => join(root, 'events-' + i + '.jsonl'))
  async function stat(file) {
    try {
      return await fs.lstat(file)
    } catch (err) {
      if (err.code !== 'ENOENT') throw err
    }
  }
  async function directory(create = false) {
    let info = await stat(root)
    if (!info && create) {
      await fs.mkdir(root, { mode: 0o700 })
      info = await stat(root)
    }
    if (info && !info.isDirectory()) throw Error('unsafe log folder')
    return !!info
  }
  function regular(info) {
    if (info && (!info.isFile() || info.nlink !== 1 || info.size > limit)) throw Error('unsafe log file')
    return info
  }
  async function open(file, mode, expected) {
    const handle = await fs.open(file, mode | (constants.O_NOFOLLOW ?? 0), 0o600)
    try {
      const info = regular(await handle.stat())
      if (expected && (expected.dev !== info.dev || expected.ino !== info.ino || expected.size !== info.size))
        throw Error('changed log file')
      return handle
    } catch (err) {
      await handle.close()
      throw err
    }
  }
  async function remove(file) {
    const info = await stat(file)
    if (!info) return
    if (!info.isFile() || info.nlink !== 1) throw Error('unsafe log file')
    await fs.unlink(file)
  }
  let knownSize
  async function append(text) {
    const bytes = Buffer.byteLength(text)
    if (bytes > limit) throw Error('oversized log batch')
    await directory(true)
    let current = regular(await stat(files[0]))
    // A crash can leave a partial final line. Inspect one byte only when
    // opening a previous session or recovering from an interrupted write.
    let separator = ''
    if (current?.size && current.size !== knownSize && current.size + bytes <= limit) {
      const reader = await open(files[0], constants.O_RDONLY, current)
      try {
        const tail = Buffer.alloc(1)
        await reader.read(tail, 0, 1, current.size - 1)
        if (tail[0] !== 10) separator = '\n'
      } finally {
        await reader.close()
      }
    }
    knownSize = undefined
    if (current && current.size + separator.length + bytes > limit) {
      separator = ''
      await remove(files.at(-1))
      for (let i = files.length - 1; i > 0; i--) {
        if (regular(await stat(files[i - 1]))) await fs.rename(files[i - 1], files[i])
      }
      current = undefined
    }
    const mode = current ? constants.O_APPEND : constants.O_CREAT | constants.O_EXCL
    const handle = await open(files[0], constants.O_WRONLY | mode, current)
    try {
      await handle.writeFile(separator + text)
    } finally {
      await handle.close()
    }
    knownSize = (current?.size ?? 0) + separator.length + bytes
    return bytes + separator.length
  }
  async function read(maxRows = Infinity) {
    const lines = []
    let incomplete = false
    if (await directory()) for (const file of files) {
      if (lines.length >= maxRows) break
      try {
        const info = regular(await stat(file))
        if (!info?.size) continue
        const handle = await open(file, constants.O_RDONLY, info)
        const buffer = Buffer.alloc(info.size)
        try {
          const { bytesRead } = await handle.read(buffer)
          if (bytesRead !== info.size) throw Error('short log')
        } finally {
          await handle.close()
        }
        // Yield during manual review/export. Avoid split() on arbitrary
        // input with a million newlines. Newest first until the final reverse.
        const data = buffer.toString()
        let end = data.length, steps = 0
        while (end > 0 && lines.length < maxRows) {
          const start = data.lastIndexOf('\n', end - 1) + 1
          if (start !== end) {
            const row = parseLine(data.slice(start, end))
            if (row) lines.push(JSON.stringify(row))
            else incomplete = true
          }
          end = start - 1
          if (++steps % 256 === 0) await yieldToUI()
        }
      } catch {
        incomplete = true
      }
    }
    return { lines: lines.reverse(), incomplete }
  }
  async function clear() {
    knownSize = undefined
    if (await directory()) {
      const results = await Promise.allSettled(files.map(remove))
      if (results.some((entry) => entry.status === 'rejected')) throw Error('log cleanup incomplete')
    }
  }
  return { append, read, clear }
}

module.exports = { logStore, fileLimit }
