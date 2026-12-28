'use strict'

const path = require('node:path')
const fs = require('node:fs')
const { resolveIds } = require('./manifest.cjs')
const { modelPlan } = require('./recommend.cjs')

// This one-time local preference is only a suggestion for the first-run
// confirmation. It grants no network permission or choice of source/proxy.
function installPreference(resources, profile, edition) {
  const input = path.join(resources, 'model-selection.ini')
  const remembered = path.join(profile, 'model-selection-seen.txt')
  try {
    if (edition === 'appimage' || edition === 'dmg') {
      // No installer on these systems. A read-only app may be mounted at
      // a different path every launch. Keep the marker with the profile.
      fs.writeFileSync(remembered, 'choose', { flag: 'wx', mode: 0o600 })
      return { mode: 'choose', ids: [] }
    }
    const stat = fs.lstatSync(input)
    if (!stat.isFile() || stat.size > 512) return
    const text = fs
      .readFileSync(input, 'utf8')
      .replace(/^\uFEFF/, '')
      .trim()
    // Also accept explicit model IDs from the previous installer.
    const match =
      /^\[models\]\r?\nbatch=(\d{15,21})\r?\n(?:choice=(light|standard|skip)|ids=([a-z,-]+))$/.exec(text)
    if (!match) return
    const [, batch, tier, choices] = match
    if (fs.existsSync(remembered) && fs.readFileSync(remembered, 'utf8').trim() === batch) return
    let preference
    if (choices) preference = { mode: 'custom', ids: resolveIds(choices.split(',')) }
    else if (tier === 'skip') preference = { mode: 'skip', ids: [] }
    else preference = { mode: tier, ids: modelPlan(tier).ids }
    fs.writeFileSync(remembered, batch)
    return preference
  } catch {
    return
  }
}

function installSelection(resources, profile) {
  return installPreference(resources, profile)?.ids ?? []
}

module.exports = { installPreference, installSelection }
