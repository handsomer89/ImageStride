'use strict'
const path = require('node:path')
const { fileURLToPath } = require('node:url')

// Only user-supplied absolute file names or local file: URIs. Electron flags,
// remote authorities and URI metadata must never be passed to the scanner.
function shellFiles(args) {
  const files = new Set()
  for (let value of args) {
    if (typeof value !== 'string' || value.startsWith('-')) continue
    if (/^file:/i.test(value)) {
      try {
        const uri = new URL(value)
        if (uri.host || uri.search || uri.hash) continue
        value = fileURLToPath(uri)
      } catch { continue }
    }
    if (path.isAbsolute(value) && path.extname(value) && !value.includes('\0')) files.add(value)
  }
  return [...files]
}
module.exports = { shellFiles }
