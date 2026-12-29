'use strict'

const fs = require('node:fs')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { crc32 } = require('node:zlib')
const { setImmediate: yieldToUI } = require('node:timers/promises')
const { directory, installation, inventory } = require('../generation/runtime.cjs')
const { inspect, remove, stamp, ensure } = require('./files.cjs')

// The launch seal alone doesn't cover additional files. Compare the entire
// unpacked file list with the pinned 7z index before reading the payloads,
// then also require all CRCs. This works for pre-location installations too.
function digest(rows, content) {
  const hash = createHash('sha256')
  for (const { name, bytes, crc } of rows)
    hash.update(JSON.stringify(content ? [name, bytes, crc] : [name, bytes]) + '\n')
  return hash.digest('hex')
}
function order(rows) {
  rows.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)
}

function layout(rows) {
  order(rows)
  return { count: rows.length, files: digest(rows, false), content: digest(rows, true) }
}

async function removeEngine(home, pack, expected = require('./engine-layouts.json')[pack.sha256]) {
  const folder = installation(home, pack)
  const ticket = path.join(folder, '.imagestride-engine.json')
  if (!fs.existsSync(folder)) return
  const { owner, runtime } = await inventory(home, pack)
  ensure(expected && runtime && owner)
  const receipt = inspect(ticket)
  const rows = []
  async function visit(relative) {
    const parent = path.join(folder, relative)
    await directory(parent)
    for (const child of fs.readdirSync(parent, { withFileTypes: true })) {
      const name = relative ? relative + '/' + child.name : child.name
      if (!relative && name === path.basename(ticket)) continue
      ensure(relative || name === 'ComfyUI' || name === 'python_embeded')
      ensure(rows.length < expected.count && name.length <= 512)
      const file = path.join(folder, name)
      if (child.isDirectory()) {
        rows.push({ name, file, bytes: -1, crc: 0, id: await directory(file) })
        await visit(name)
      } else {
        const info = inspect(file)
        rows.push({ name, file, bytes: Number(info.size), info })
      }
    }
  }
  await visit('')
  order(rows)
  ensure(rows.length === expected.count && digest(rows, false) === expected.files)
  const buffer = Buffer.allocUnsafe(1024 * 1024)
  let n = 0
  for (const row of rows) {
    if (!row.info) continue
    if (++n % 128 === 0) await yieldToUI()
    const fd = fs.openSync(row.file, 'r')
    try {
      ensure(stamp(fs.fstatSync(fd, { bigint: true })) === stamp(row.info))
      row.crc = 0
      let read = 0
      while (read < row.bytes) {
        const size = fs.readSync(fd, buffer, 0, Math.min(buffer.length, row.bytes - read))
        ensure(size)
        row.crc = crc32(buffer.subarray(0, size), row.crc)
        read += size
      }
    } finally {
      fs.closeSync(fd)
    }
  }
  ensure(digest(rows, true) === expected.content && await directory(folder) === owner)
  // Never recursively remove the slot. A new file appearing after verification
  // survives and prevents removal of its parent. Keep the receipt until last.
  for (const row of rows.reverse()) {
    if (row.info) remove(row.file, row.info)
    else {
      ensure(await directory(row.file) === row.id)
      fs.rmdirSync(row.file)
    }
  }
  ensure(await directory(folder) === owner)
  remove(ticket, receipt)
  fs.rmdirSync(folder)
}

module.exports = { layout, removeEngine }
