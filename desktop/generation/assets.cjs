'use strict'

const { manifest } = require('./catalog.cjs')
const { weightService } = require('./weights/service.cjs')

// Entry for the Electron main process only. IPC accepts a version name,
// never a manifest, file destination, URL or renderer-supplied filesystem path.
function createAssets({ directory, fallback, int4Folder, notify, policy, checked }) {
  return weightService({ directory, fallback, int4Folder, notify, policy, checked }, manifest)
}
module.exports = { createAssets }
