'use strict'

// Emit a fixed list of relative paths for upload-artifact, never globs or
// filenames taken from the checksum file. Nothing here publishes a release.
const assert = require('node:assert/strict')
const { lstat, readFile } = require('node:fs/promises')
const { join } = require('node:path')
const { assetName, digest, targets } = require('../desktop/update-manifest.cjs')
const { version } = require('../package.json')

async function checkedAssets(id, folder) {
  const target = targets.find(item => item.id === id)
  assert.ok(target, 'Unknown desktop target')
  const names = target.kinds.map(kind => assetName(version, kind))
  const sums = join(folder, target.sums)
  assert.ok((await lstat(sums)).isFile(), 'Expected a checksum file')
  let expected = ''
  for (const name of names) {
    const { sha256 } = await digest(join(folder, name))
    expected += sha256 + '  ' + name + '\n'
  }
  assert.equal((await readFile(sums, 'utf8')).replaceAll('\r\n', '\n'), expected, 'Package checksum mismatch')
  return [...names, target.sums]
}

if (require.main === module) {
  const folder = 'release/' + version
  checkedAssets(process.argv[2], folder).then(names => {
    console.log('paths<<FILES')
    for (const name of names) console.log(folder + '/' + name)
    console.log('FILES')
  }).catch(error => {
    console.error(error.message)
    process.exitCode = 1
  })
}

module.exports = { checkedAssets }
