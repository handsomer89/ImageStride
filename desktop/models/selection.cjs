const path = require('node:path')
const fs = require('node:fs')
const { resolveIds } = require('./manifest.cjs')

// A request is consumed once per local user and installer batch. The installer
// can encode only known IDs, never paths, URLs or proxy instructions.
function installSelection(resources, profile) {
  const input = path.join(resources, 'model-selection.ini')
  const remembered = path.join(profile, 'model-selection-seen.txt')
  try {
    if (fs.statSync(input).size > 512) return []
    const text = fs
      .readFileSync(input, 'utf8')
      .replace(/^\uFEFF/, '')
      .trim()
    const match = /^\[models\]\r?\nbatch=(\d{15,21})\r?\nids=([a-z,-]+)$/.exec(text)
    if (!match) return []
    const [, batch, choices] = match
    const ids = resolveIds(choices.split(','))
    if (fs.existsSync(remembered) && fs.readFileSync(remembered, 'utf8').trim() === batch) return []
    fs.writeFileSync(remembered, batch)
    return ids
  } catch {
    return []
  }
}
module.exports = { installSelection }
