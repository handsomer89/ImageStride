'use strict'

const fs = require('node:fs')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { brotliDecompressSync, crc32 } = require('node:zlib')
const { directory, installation, inventory } = require('../generation/runtime.cjs')
const { inspect, remove, removeEmpty, stamp, ensure } = require('./files.cjs')

// Read the bundled index only for a verified installation. Its paths come
// from the pinned releases, never from directory listings or user settings.
let layouts
function layout(pack) {
  if (!layouts) {
    const data = fs.readFileSync(path.join(__dirname, 'engine-layouts.br'))
    ensure(createHash('sha256').update(data).digest('hex') === require('./engine-layouts.json').sha256)
    layouts = JSON.parse(brotliDecompressSync(data))
  }
  return layouts[pack.sha256]
}

function checksum(rows) {
  return createHash('sha256').update(JSON.stringify(rows)).digest().subarray(0, 16).toString('base64url')
}

function crc(file, info, buffer) {
  const fd = fs.openSync(file, 'r')
  try {
    ensure(stamp(fs.fstatSync(fd, { bigint: true })) === stamp(info))
    let value = 0, left = Number(info.size)
    while (left) {
      const read = fs.readSync(fd, buffer, 0, Math.min(left, buffer.length))
      ensure(read)
      value = crc32(buffer.subarray(0, read), value)
      left -= read
    }
    return value
  } finally {
    fs.closeSync(fd)
  }
}

function discardGroup(dir, [bytes, expected, names], sealed, buffer) {
  const files = names.map(name => {
    const file = path.join(dir, name)
    const info = inspect(file)
    ensure(info)
    return { name, file, info }
  })
  ensure(files.reduce((sum, { info }) => sum + Number(info.size), 0) === bytes)
  const [first] = files
  if (files.length === 1 && sealed.has(first.file)) {
    ensure(stamp(first.info) === sealed.get(first.file))
  } else {
    ensure(checksum(files.map(({ name, file, info }) => [name, Number(info.size), crc(file, info, buffer)])) === expected)
  }
  for (const { file, info } of files) remove(file, info)
}

async function removeEngine(home, pack, expected) {
  const folder = installation(home, pack)
  if (!inspect(folder, true)) return
  const ticket = path.join(folder, '.imagestride-engine.json')
  const receipt = inspect(ticket)
  ensure(receipt)
  // runtime.cjs seals the device, inode, size and mtime of these DLLs.
  // Bind the same files across inventory() and unlink without rereading GB.
  const sealed = new Map()
  for (const name of ['torch_cpu.dll', pack.library]) {
    const file = path.join(folder, 'python_embeded/Lib/site-packages/torch/lib', name)
    const info = inspect(file)
    ensure(info)
    sealed.set(file, stamp(info))
  }
  const { owner, runtime } = await inventory(home, pack)
  ensure(runtime && owner && await directory(folder) === owner)
  const dirs = expected ?? layout(pack)
  ensure(dirs?.length)
  // Retire the slot before any partial removal. A later engine reinstall
  // must never treat leftover private files as a damaged, owned runtime.
  const buffer = Buffer.allocUnsafe(1024 * 1024)
  remove(ticket, receipt)
  let incomplete = false
  for (const [relative, groups] of dirs) {
    ensure(await directory(folder) === owner)
    const dir = path.join(folder, relative)
    try {
      const id = await directory(dir)
      for (const group of groups) {
        try { discardGroup(dir, group, sealed, buffer) } catch { incomplete = true }
      }
      ensure(await directory(dir) === id)
      removeEmpty(dir)
    } catch { incomplete = true }
  }
  ensure(await directory(folder) === owner)
  removeEmpty(folder)
  ensure(!incomplete)
}

module.exports = { layout, checksum, removeEngine }
