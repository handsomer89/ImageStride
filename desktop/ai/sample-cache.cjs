'use strict'
const fs = require('node:fs/promises')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { retryDelay } = require('./providers.cjs')

const entryLimit = 192
const byteLimit = 64 * 1024
const lifetime = 30 * 24 * 60 * 60 * 1000
const times = (items) =>
  Array.isArray(items) && items.length <= 3 && items.every((x) => Number.isInteger(x) && x > 0 && x <= 180000)

function fresh(row, now) {
  return row && row.at <= now && now - row.at < (row.failed ? retryDelay : lifetime)
}

function valid(row, now) {
  return (
    typeof row?.key === 'string' && /^[0-9a-f]{64}$/.test(row.key) &&
    Number.isSafeInteger(row.at) && fresh(row, now) &&
    typeof row.failed === 'boolean' && times(row.cold) && times(row.warm) &&
    (!row.failed || (!row.cold.length && !row.warm.length)) &&
    Number.isInteger(row.memoryMiB) && row.memoryMiB >= 0 && row.memoryMiB <= 2 ** 20
  )
}

async function read(file, now) {
  const info = await fs.lstat(file)
  if (!info.isFile() || info.size > byteLimit) return []
  const handle = await fs.open(file, 'r')
  try {
    const bytes = Buffer.alloc(info.size + 1)
    const { bytesRead } = await handle.read(bytes)
    if (bytesRead !== info.size) return []
    const list = JSON.parse(bytes.toString('utf8', 0, bytesRead))
    if (!Array.isArray(list) || list.length > entryLimit) return []
    // Never carry forward other fields from a cache written outside the app.
    return list.filter((row) => valid(row, now)).map(({ key, at, failed, cold, warm, memoryMiB }) =>
      ({ key, at, failed, cold, warm, memoryMiB }))
  } finally {
    await handle.close()
  }
}

async function write(file, rows) {
  const part = file + '.' + randomUUID() + '.tmp'
  const bytes = JSON.stringify(rows)
  if (Buffer.byteLength(bytes) > byteLimit) return
  const handle = await fs.open(part, 'wx', 0o600)
  try {
    try {
      await handle.writeFile(bytes)
    } finally {
      await handle.close()
    }
    await fs.rename(part, file)
  } catch (error) {
    await fs.unlink(part).catch(() => {})
    throw error
  }
}

function createSampleCache(profile, now) {
  const file = path.join(profile, 'vision-backends-v1.json')
  const records = new Map()
  let loading, saving, timer
  let dirty = false

  // The main process owns the application single-instance lock and this store.
  // Coalesce changes while one atomic replacement is in flight.
  async function save() {
    while (dirty) {
      dirty = false
      await write(file, [...records.values()]).catch(() => {})
    }
    saving = undefined
  }
  function flush() {
    clearTimeout(timer)
    timer = undefined
    if (dirty) saving ??= save()
    return saving
  }
  return {
    load() {
      loading ??= read(file, now()).catch(() => []).then((rows) => {
        for (const row of rows) records.set(row.key, row)
      })
      return loading
    },
    get(key) {
      const row = records.get(key)
      if (fresh(row, now())) return row
    },
    put(key, { failed = false, cold = [], warm = [], memoryMiB = 0 }) {
      const row = { key, at: now(), failed, cold, warm, memoryMiB }
      if (!valid(row, row.at)) return
      records.delete(key)
      records.set(key, row)
      if (records.size > entryLimit) records.delete(records.keys().next().value)
      dirty = true
      // A burst of photos can supply all cold and warm samples in one write.
      if (!timer && !saving) timer = setTimeout(flush, 3000).unref()
    },
    flush,
  }
}

module.exports = { createSampleCache }
