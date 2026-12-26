'use strict'

const { manifest } = require('./catalog.cjs')
const { weightService } = require('./weights/service.cjs')

// Entry for the Electron main process only. IPC accepts a version name,
// never a manifest, file destination, URL or renderer-supplied filesystem path.
function createAssets({ directory, external, int4Folder, runtimeRoot, notify }) {
  return weightService({ directory, external, int4Folder, runtimeRoot, notify }, manifest)
}
module.exports = { createAssets }
