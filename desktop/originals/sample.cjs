const fs = require('node:fs/promises')
const sync = require('node:fs')
const { constants } = sync
const { createHash } = require('node:crypto')

const block = 16 * 1024
const maximum = 512 * 1024 * 1024

// Version 1 identifies likely accidental substitutions without rereading a
// large original. It is deliberately not a whole-file integrity guarantee.
function ranges(size) {
  if (!Number.isSafeInteger(size) || size <= 0 || size > maximum) throw Error('原片大小无效')
  if (size <= 3 * block) return [[0, size]]
  return [0, Math.floor((size - block) / 2), size - block].map((offset) => [offset, block])
}

function hash(size) {
  return createHash('sha256').update('ImageStride sample v1\n' + size + '\n')
}

function sampleBytes(bytes) {
  const size = bytes.length
  const digest = hash(size)
  for (const [start, length] of ranges(size)) digest.update(bytes.subarray(start, start + length))
  return { size, digest: digest.digest('hex') }
}

function sameFile(a, b) {
  return a.dev === b.dev && a.ino === b.ino && a.birthtimeNs === b.birthtimeNs
}

function unchanged(a, b) {
  return sameFile(a, b) && a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs
}

// The picker supplies a bigint lstat. During an already-authorized RAW import
// no extra picker is needed. Check the handle before and after reading either way.
async function sampleFile(file, expected) {
  const handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  try {
    const info = await handle.stat({ bigint: true })
    if (!info.isFile() || (expected && (!unchanged(expected, info) || info.nlink !== 1n)))
      throw Error('文件已发生变化')
    const size = Number(info.size)
    const digest = hash(size)
    for (const [start, length] of ranges(size)) {
      const bytes = Buffer.allocUnsafe(length)
      let filled = 0
      while (filled < length) {
        const { bytesRead } = await handle.read(bytes, filled, length - filled, start + filled)
        if (!bytesRead) throw Error('未能读取完整样本')
        filled += bytesRead
      }
      digest.update(bytes)
    }
    if (!unchanged(info, await handle.stat({ bigint: true }))) throw Error('读取期间文件变化')
    return { size, digest: digest.digest('hex') }
  } finally {
    await handle.close()
  }
}

// original(id) is a synchronous authorization boundary used by RAW workers
// and the shell. Read at most 48 KiB on a new or changed file, never a frame.
function sampleFileSync(file, expected) {
  const fd = sync.openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  try {
    const info = sync.fstatSync(fd, { bigint: true })
    if (!unchanged(expected, info) || info.nlink !== 1n) throw Error('文件已发生变化')
    const size = Number(info.size)
    const digest = hash(size)
    for (const [start, length] of ranges(size)) {
      const bytes = Buffer.allocUnsafe(length)
      let filled = 0
      while (filled < length) {
        const n = sync.readSync(fd, bytes, filled, length - filled, start + filled)
        if (!n) throw Error('未能读取完整样本')
        filled += n
      }
      digest.update(bytes)
    }
    if (!unchanged(info, sync.fstatSync(fd, { bigint: true }))) throw Error('读取期间文件变化')
    return { size, digest: digest.digest('hex') }
  } finally {
    sync.closeSync(fd)
  }
}

module.exports = { sampleBytes, sampleFile, sampleFileSync, sameFile, unchanged }
