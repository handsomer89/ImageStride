'use strict'

const { levels, safeFields } = require('./schema.cjs')
const { logStore } = require('./storage.cjs')

const interval = 60_000
const verbosePeriod = 15 * interval
const capacity = 256

function createJournal({ dir, storage = logStore(dir), now = Date.now, timer = setTimeout }) {
  let pending = new Array(capacity), head = 0, size = 0, scheduled, generation = 0
  let degraded = false, verboseUntil = 0, lastMinute, urgent = -Infinity, closed = false
  let counters = {}
  const signatures = new Map()
  const stats = { accepted: 0, coalesced: 0, dropped: 0, writes: 0, bytes: 0 }
  let tail = Promise.resolve()
  function sequence(operation) {
    const result = tail.then(operation)
    tail = result.catch(() => {})
    return result
  }
  function rows() {
    return Array.from({ length: size }, (_, i) => pending[(head + i) % capacity])
  }
  function reset() {
    pending = new Array(capacity)
    head = size = 0
    signatures.clear()
  }
  function push(row) {
    if (size === capacity) {
      const old = pending[head]
      if (signatures.get(old.key) === old) signatures.delete(old.key)
      head = (head + 1) % capacity
      stats.dropped++
    } else size++
    pending[(head + size - 1) % capacity] = row
    signatures.set(row.key, row)
  }
  function schedule(delay) {
    if (scheduled || closed) return
    scheduled = timer(() => {
      scheduled = undefined
      void flush()
    }, delay)
    scheduled.unref?.()
  }
  function status() {
    if (now() >= verboseUntil) verboseUntil = 0
    return { verboseUntil, degraded }
  }
  function record(event, fields) {
    const level = levels.get(event)
    if (!level || closed) return
    const at = now()
    const detailed = !!status().verboseUntil
    if (level === 'debug' && !detailed) return
    const minute = Math.floor(at / interval)
    if (minute !== lastMinute) {
      lastMinute = minute
      counters = { normal: 0, faults: 0, fatal: 0 }
    }
    const clean = safeFields(fields)
    // Group noisy latencies and batch sizes without collapsing different
    // decoders, models, profile choices or error codes.
    const { ms, count, failed, megapixels, ...identity } = clean
    const key = [event, detailed ? Math.floor(at / 2000) : minute, JSON.stringify(identity)].join(':')
    const previous = signatures.get(key)
    if (previous) {
      const last = previous.data
      last.repeat = Math.min(1000000, last.repeat + 1)
      // Keep batch totals and peak cost. Re-canonicalize only when a later
      // observation supplies an optional field missing in the first one.
      const normalize = (ms !== undefined && last.ms === undefined) ||
        (count !== undefined && last.count === undefined) || (failed !== undefined && last.failed === undefined) ||
        (megapixels !== undefined && last.megapixels === undefined)
      if (ms !== undefined) last.ms = Math.max(ms, last.ms ?? 0)
      if (megapixels !== undefined) last.megapixels = Math.max(megapixels, last.megapixels ?? 0)
      if (count !== undefined) last.count = Math.min(1000000, count + (last.count ?? 0))
      if (failed !== undefined) last.failed = Math.min(1000000, failed + (last.failed ?? 0))
      if (normalize)
        previous.data = { at: last.at, event, level, repeat: last.repeat, ...safeFields(last) }
      stats.coalesced++
      return
    }
    const group = level === 'fatal' ? 'fatal' : level === 'error' || level === 'warn' ? 'faults' : 'normal'
    const limit = group === 'fatal' ? 8 : group === 'faults' ? 24 : detailed ? 160 : 48
    if (event !== 'app.exit' && ++counters[group] > limit) {
      stats.dropped++
      return
    }
    stats.accepted++
    push({ key, data: { at, event, level, repeat: 1, ...clean } })
    // The first batch captures startup even if the next session ends abruptly.
    // Never start a recurring timer or wait for a write on the edit path.
    if (level === 'fatal' && at - urgent >= 5000) {
      urgent = at
      void flush()
    } else schedule(event === 'app.start' ? 5000 : interval)
  }
  function flush() {
    clearTimeout(scheduled)
    scheduled = undefined
    // An older flush may still be queued when the user clears the log.
    // It must not consume events recorded after that clear.
    const epoch = generation
    return sequence(async () => {
      if (!size || epoch !== generation) return
      const batch = rows()
      reset()
      try {
        const text = batch.map((row) => JSON.stringify(row.data) + '\n').join('')
        stats.bytes += await storage.append(text)
        stats.writes++
        degraded = false
      } catch {
        degraded = true
        if (epoch !== generation) return
        const recent = rows()
        reset()
        for (const item of batch) push(item)
        for (const item of recent) push(item)
        // A new event may schedule a retry. An idle or read-only machine
        // must never spin on failed writes.
      }
    })
  }
  function clear() {
    generation++
    clearTimeout(scheduled)
    scheduled = undefined
    reset()
    return sequence(async () => {
      try {
        await storage.clear()
        degraded = false
        return true
      } catch {
        degraded = true
        return false
      }
    })
  }
  function snapshot(limit = Infinity) {
    if (!(limit > 0)) return Promise.resolve([])
    return sequence(async () => {
      const memory = rows().slice(-limit).map((row) => JSON.stringify(row.data))
      try {
        const { lines, incomplete } = await storage.read(Math.max(0, limit - memory.length))
        if (incomplete) degraded = true
        return lines.concat(memory)
      } catch {
        degraded = true
        return memory
      }
    })
  }
  function verbose(on) {
    verboseUntil = on ? now() + verbosePeriod : 0
    record(on ? 'diagnostics.enabled' : 'diagnostics.disabled')
  }
  function close() {
    if (!closed) record('app.exit')
    closed = true
    return flush()
  }
  return { record, status, clear, snapshot, flush, verbose, close, stats: () => ({ ...stats, queued: size }) }
}
module.exports = { createJournal, capacity, interval, verbosePeriod }
