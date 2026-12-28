'use strict'

// Source-only Electron entry. Never point this at an installed app or an
// existing user profile. The control has all the same instrumentation callers
// but never starts a sink, so even queued/collapsed records must stay at zero.
const assert = require('node:assert/strict')
const { realpathSync, writeFileSync } = require('node:fs')
const { basename, dirname, join, resolve } = require('node:path')
const { app } = require('electron')

const root = resolve(__dirname, '../..')
const profile = realpathSync(app.getPath('userData'))
const work = dirname(profile)
const mode = app.commandLine.getSwitchValue('bench-diagnostics')
assert.equal(dirname(work), join(realpathSync(root), '.local'))
assert.match(basename(work), /^diagnostics-perf-[a-zA-Z0-9]{6}$/)
assert.match(basename(profile), /^[1-4]-(off|default)$/)
assert.equal(basename(profile).slice(2), mode)
app.getAppPath = () => root

const events = require('../../desktop/diagnostics/events.cjs')
if (mode === 'off') events.start = () => {}
global.diagnosticsStats = () => events.stats()
require('../../desktop/main.cjs')

// app.quit() goes through the real save and will-quit handlers first. Don't
// force a flush or add records. Export counters only once, outside the timed
// workload and the application log directory, after the last natural write.
app.once('quit', () => {
  writeFileSync(join(work, basename(profile) + '.json'), JSON.stringify(events.stats()), { flag: 'wx' })
})
