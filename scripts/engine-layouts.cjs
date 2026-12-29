'use strict'

// For maintainers updating the pinned Windows engines. Read the official
// local .7z files without extracting or launching any of their contents:
// node scripts/engine-layouts.cjs <directory> [7za] > desktop/uninstall/engine-layouts.json
const { execFileSync } = require('node:child_process')
const { createReadStream } = require('node:fs')
const { join } = require('node:path')
const { createHash } = require('node:crypto')
const { packs } = require('../desktop/generation/engine-catalog.cjs')
const { layout } = require('../desktop/uninstall/engine.cjs')

function index(file, exe = '7za') {
  const list = execFileSync(exe, ['l', '-slt', '-sccUTF-8', '-ba', '--', file],
    { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  const rows = []
  for (const entry of list.split(/\r?\n\r?\n/)) {
    const name = /^Path = ComfyUI_windows_portable\/((?:ComfyUI|python_embeded)(?:\/.*)?)$/m
      .exec(entry.replaceAll('\\', '/'))?.[1]
    if (!name) continue
    const directory = /^Attributes = D/m.test(entry)
    const bytes = directory ? -1 : Number(/^Size = (\d+)$/m.exec(entry)[1])
    const crc = bytes > 0 ? parseInt(/^CRC = ([0-9A-F]{8})$/im.exec(entry)[1], 16) : 0
    rows.push({ name, bytes, crc })
  }
  return layout(rows)
}

async function main(dir, exe) {
  const result = {}
  for (const pack of packs) {
    const file = join(dir, pack.file)
    const hash = createHash('sha256')
    for await (const buffer of createReadStream(file)) hash.update(buffer)
    if (hash.digest('hex') !== pack.sha256) throw Error(pack.file)
    result[pack.sha256] = index(file, exe)
  }
  console.log(JSON.stringify(result, null, 2))
}
if (require.main === module) main(process.argv[2], process.argv[3])

module.exports = { index }
