// Isolated Electron entry. Exercise the real marker reader, model service,
// queue, partial files, hashing, IPC, agreement and UI without networking.
const assert = require('node:assert/strict')
const { app } = require('electron')
const { createHash } = require('node:crypto')
const { realpathSync } = require('node:fs')
const { join, basename, dirname, resolve } = require('node:path')
const { Readable } = require('node:stream')
const { setTimeout: delay } = require('node:timers/promises')

const root = resolve(__dirname, '../..')
app.getAppPath = () => root
const profile = realpathSync(app.getPath('userData'))
assert.equal(dirname(profile), realpathSync(join(root, '.local')))
assert.match(basename(profile), /^onboarding-[\w-]+$/)
const probe = (global.modelTest = { requests: [], batches: [], mode: 'stop', lists: 0 })
// Force the compact automatic runtime profile regardless of the test host.
// Neither installer tier is allowed to depend on this simulated capacity.
require('node:os').totalmem = () => 16 * 1024 ** 3
const { modelPlan } = require('../../desktop/models/recommend.cjs')
const tier = app.commandLine.getSwitchValue('model-plan')
const plan = modelPlan(tier)
const marker = require('../../desktop/models/selection.cjs')
const read = marker.installPreference
marker.installPreference = () => read(profile, profile)

// The synthetic bodies are never valid for production. Keep the actual
// lengths for accurate size labels. No model or image is checked into Git.
const store = require('../../desktop/models/store.cjs')
const create = store.createModelStore
store.createModelStore = (options) => {
  const chunk = Buffer.alloc(256 * 1024, 7)
  const manifest = options.manifest.map((row) => {
    if (!plan.ids.includes(row.id)) return row
    const hash = createHash('sha256')
    for (let left = row.bytes; left > 0; left -= chunk.length) hash.update(chunk.subarray(0, left))
    return { ...row, sha256: hash.digest('hex') }
  })
  // Give the migration verifier the same synthetic digests as the downloader.
  if (manifest.some((row) => row.id === 'face'))
    require('../../desktop/models/locations.cjs').catalogs.models = manifest
  return create({
    ...options,
    manifest,
    async transport(url, { headers, proxy, signal }) {
      const { id, bytes } = manifest.find((m) => m.sources.some((s) => s.url === url))
      const offset = headers.range ? Number(headers.range.slice(6, -1)) : 0
      probe.requests.push({ id, offset, proxy })
      assert.ok(plan.ids.includes(id))
      if (probe.mode === 'offline') throw Error('offline')
      async function* chunks() {
        for (let left = bytes - offset; left > 0; left -= chunk.length) {
          if (probe.mode === 'stop') await delay(270, null, { signal })
          yield (probe.mode === 'bad' ? Buffer.alloc(chunk.length) : chunk).subarray(0, left)
        }
      }
      return {
        status: offset ? 206 : 200,
        headers: offset ? { 'content-range': 'bytes ' + offset + '-' + (bytes - 1) + '/' + bytes } : {},
        body: Readable.from(chunks()),
      }
    },
  })
}
const service = require('../../desktop/models/service.cjs')
const original = service.createModelService
service.createModelService = (opts) => {
  const models = original({
    ...opts,
    app: { getPath: app.getPath.bind(app), getVersion: app.getVersion.bind(app), isPackaged: true },
  })
  const install = models.handlers.modelInstall
  models.handlers.modelInstall = (ids, proxy) => {
    probe.batches.push([...ids])
    return install(ids, proxy)
  }
  const list = models.handlers.modelList
  models.handlers.modelList = async () => {
    const result = await list()
    probe.lists++
    return result
  }
  models.handlers.inference = () => {
    throw Error('Synthetic model must not be executed')
  }
  return models
}
require('../../desktop/main.cjs')
