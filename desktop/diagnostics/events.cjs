'use strict'

const { createJournal } = require('./journal.cjs')
const { safeFields, system, gpu, errorCode } = require('./schema.cjs')

let journal
let environment = {}
let cards = []

function record(event, fields) {
  try {
    journal?.record(event, fields)
  } catch {} // Diagnostics must never interrupt rendering, saving, or shutdown.
}
function start(options) {
  if (journal) return
  try {
    journal = createJournal(options)
    environment = safeFields(system(options.version, options.compact, options.profile))
    record('app.start', environment)
  } catch {}
}
function adapters(list) {
  if (!journal) return
  try {
    cards = list?.slice(0, 4).map((card) => safeFields(gpu(card))) ?? []
    for (const card of cards) record('system.gpu', card)
  } catch {}
}
function summary() {
  return ['ImageStride ' + (environment.version ?? ''), JSON.stringify(environment),
    ...(cards.length ? cards.map((card) => 'GPU ' + JSON.stringify(card)) : ['GPU unavailable'])]
}
module.exports = {
  start, record, adapters, summary, errorCode,
  stats: () => journal?.stats() ?? { bytes: 0, writes: 0, queued: 0, accepted: 0, dropped: 0, coalesced: 0 },
  status: () => journal?.status() ?? { degraded: true, verboseUntil: 0 },
  flush: () => journal?.flush() ?? Promise.resolve(),
  close: () => journal?.close() ?? Promise.resolve(),
  clear: () => journal?.clear() ?? Promise.resolve(false),
  snapshot: (limit) => journal?.snapshot(limit) ?? Promise.resolve([]),
  verbose: (on) => journal?.verbose(on),
}
