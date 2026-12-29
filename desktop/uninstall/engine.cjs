'use strict'

const fs = require('node:fs')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { brotliDecompressSync } = require('node:zlib')
const { directory, installation, inventory, receipt, retired } = require('../generation/runtime.cjs')
const { inspect, removeEmpty, ensure } = require('./files.cjs')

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

// Retire the receipt atomically before touching the payload. Interrupted
// cleanup is resumable, and the slot is neither executable nor blocked.
async function removeEngine(home, pack, expected, owner) {
  const folder = installation(home, pack)
  if (!inspect(folder, true)) return
  const slot = await inventory(home, pack)
  const id = slot.retired || slot.owner
  ensure(id && (!owner || owner === id) && (slot.retired || slot.runtime || owner))
  const dirs = expected ?? layout(pack)
  ensure(dirs?.length)
  const ticket = path.join(folder, retired)
  if (!slot.retired) {
    ensure(!inspect(ticket))
    await fs.promises.rename(path.join(folder, receipt), ticket)
  }
  let incomplete = false
  for (const [relative, files] of dirs) {
    const dir = path.join(folder, relative)
    try {
      if (!inspect(dir, true)) continue
      ensure(await directory(folder) === id)
      for (const name of files) {
        const file = path.join(dir, name)
        try {
          const info = fs.lstatSync(file, { throwIfNoEntry: false })
          if (info?.isFile() && info.nlink === 1) fs.unlinkSync(file)
        } catch { incomplete = true }
      }
      removeEmpty(dir)
    } catch { incomplete = true }
  }
  ensure(!incomplete && await directory(folder) === id)
  if (fs.readdirSync(folder).length === 1) {
    fs.unlinkSync(ticket)
    removeEmpty(folder)
  }
}

module.exports = { layout, removeEngine }
