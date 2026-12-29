'use strict'

// node scripts/engine-layouts.cjs <local directory of official .7z files> [7za]
// Only inspect the verified archives. Do not extract or execute their contents.
const { execFileSync } = require('node:child_process')
const { createReadStream, writeFileSync } = require('node:fs')
const { join, posix } = require('node:path')
const { createHash } = require('node:crypto')
const { brotliCompressSync, constants } = require('node:zlib')
const { packs } = require('../desktop/generation/engine-catalog.cjs')
const { checksum } = require('../desktop/uninstall/engine.cjs')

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
  return rows
}

// A small file conflict can only retain its own group. Large binaries stand
// alone. Store one digest per group instead of 220,000 individual CRCs.
function group(rows) {
  const dirs = new Map()
  for (const { name, bytes, crc } of rows.toSorted((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) {
    if (!/^(?:ComfyUI|python_embeded)(?:\/|$)/.test(name) ||
        name.split('/').some(part => !part || /[. ]$|[<>:"\\|?*\x00-\x1f]/.test(part))) throw Error(name)
    if (bytes === -1) dirs.set(name, [])
    else dirs.get(posix.dirname(name)).push([posix.basename(name), bytes, crc])
  }
  return [...dirs].reverse().map(([dir, files]) => {
    const groups = []
    let batch = [], total = 0
    function flush() {
      if (batch.length) groups.push([total, checksum(batch), batch.map(([name]) => name)])
      batch = []
      total = 0
    }
    for (const item of files) {
      if (batch.length === 128 || total + item[1] > 4 * 1024 * 1024) flush()
      batch.push(item)
      total += item[1]
    }
    flush()
    return [dir, groups]
  })
}

function save(layouts, destination) {
  const data = brotliCompressSync(JSON.stringify(layouts), { params: {
    [constants.BROTLI_PARAM_QUALITY]: 10, [constants.BROTLI_PARAM_LGWIN]: 24,
  } })
  const sha256 = createHash('sha256').update(data).digest('hex')
  writeFileSync(join(destination, 'engine-layouts.br'), data)
  writeFileSync(join(destination, 'engine-layouts.json'), JSON.stringify({ sha256 }, null, 2) + '\n')
}

async function main(dir, exe) {
  const layouts = {}
  for (const pack of packs) {
    const file = join(dir, pack.file)
    const hash = createHash('sha256')
    for await (const buffer of createReadStream(file)) hash.update(buffer)
    if (hash.digest('hex') !== pack.sha256) throw Error(pack.file)
    layouts[pack.sha256] = group(index(file, exe))
  }
  save(layouts, join(__dirname, '../desktop/uninstall'))
}
if (require.main === module) main(process.argv[2], process.argv[3])

module.exports = { index, group, save }
