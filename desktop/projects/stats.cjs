'use strict'

// Node's test runner reads the same source without an editor build.
const { modified, blank } = process.versions.electron
  ? require('../../dist/windows/modified.cjs') : require('../../src/core/model.ts')
const empty = blank()
function count(photos, before) {
  let edited = 0, exported = 0
  function add({ edit, exported: done }, delta) {
    if (edit && modified({ ...empty, ...edit, values: { ...empty.values, ...edit.values } })) edited += delta
    if (done) exported += delta
  }
  for (const photo of photos) {
    if (before) add(JSON.parse(before.get(photo.id).content), -1)
    add(photo, 1)
  }
  return { edited, exported }
}
module.exports = { count }
