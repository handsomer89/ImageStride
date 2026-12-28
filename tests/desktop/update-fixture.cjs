// Test entry only. The production entry has no URL, key or launch override.
// Keep the real IPC, verifier, autosave and close path. Stub the HTTP boundary,
// native confirmation and the last platform-specific operation.
const assert = require('node:assert/strict')
const { createHash, generateKeyPairSync, sign } = require('node:crypto')
const { realpathSync, writeFileSync } = require('node:fs')
const { join, basename, dirname, resolve } = require('node:path')
const { app, dialog, ipcMain } = require('electron')
process.on('uncaughtExceptionMonitor', (e) => console.error(e))
dialog.showErrorBox = (...args) => console.error(...args)
app.getAppPath = () => resolve(__dirname, '../..')
const updates = require('../../desktop/updates.cjs')
const { assetName, targetFor } = require('../../desktop/update-manifest.cjs')
const profile = realpathSync(app.getPath('userData'))
assert.equal(dirname(profile), realpathSync(resolve(__dirname, '../../.local')))
assert.match(basename(profile), /^updates-[\w-]+$/)
const kind = app.commandLine.getSwitchValue('edition')
const { manifestName, kinds, platform, arch } = targetFor(kind)
const probe = (global.updateTest = {
  mode: 'ok',
  checks: 0,
  prompts: [],
  answer: 0,
  saves: 0,
  failSave: false,
})
const { publicKey, privateKey } = generateKeyPairSync('ed25519')
const version = '1.10.0'
const origin = 'https://github.com/handsomer89/ImageStride/releases'
const payload = Buffer.alloc(16384, 23)
const files = kinds.map((kind) => ({
  kind,
  name: assetName(version, kind),
  size: payload.length,
  sha256: createHash('sha256').update(payload).digest('hex'),
}))
const raw = Buffer.from(
  JSON.stringify({
    format: 'ImageStrideUpdate/1',
    version,
    platform,
    arch,
    notes: 'Release <img src="test">',
    files,
  }),
)
const objects = new Map([
  [manifestName, raw],
  [manifestName + '.sig', sign(null, raw, privateKey)],
  [assetName(version, kind), payload],
])
async function request(href, { signal }) {
  if (href === 'https://api.github.com/repos/handsomer89/ImageStride/releases/latest') {
    probe.checks++
    if (probe.mode === 'offline') throw Error('Offline')
    const tag = 'v' + (probe.mode === 'current' ? '1.9.0' : version)
    return Response.json({
      tag_name: tag,
      html_url: origin + '/tag/' + tag,
      draft: false,
      prerelease: false,
      assets: Array.from(objects, ([name, data]) => ({
        name,
        state: 'uploaded',
        size: data.length,
        browser_download_url: origin + '/download/' + tag + '/' + name,
      })),
    })
  }
  const name = basename(href)
  const data = objects.get(name)
  assert.ok(data)
  if (name.endsWith('.sig') && probe.mode === 'untrusted') return new Response(Buffer.alloc(64))
  if (data === payload) {
    if (probe.mode === 'corrupt') return new Response(payload.subarray(1))
    if (probe.mode === 'pause')
      return new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(payload.subarray(0, 8192))
            signal.addEventListener('abort', () => controller.error(signal.reason), { once: true })
          },
        }),
      )
  }
  return new Response(data)
}
dialog.showMessageBoxSync = (_, options) => {
  probe.prompts.push(options)
  return probe.answer
}
const handle = ipcMain.handle.bind(ipcMain)
ipcMain.handle = (channel, fn) =>
  handle(channel, (...args) => {
    if (channel === 'studio:save' || channel === 'studio:saveDelta') {
      if (probe.failSave) throw Error('Simulated storage error')
      probe.saves++
    }
    return fn(...args)
  })
function complete(edition, target) {
  assert.equal(edition, kind)
  assert.equal(basename(target), assetName(version, kind))
  writeFileSync(join(profile, 'confirmed.json'), JSON.stringify({ ...probe, edition }), { flag: 'wx' })
}
updates.createUpdater = ({ emit }) =>
  updates.updateService({
    current: '1.9.0',
    kind,
    emit,
    request,
    folder: join(profile, 'updates'),
    key: publicKey.export({ type: 'spki', format: 'pem' }),
    shell: {
      showItemInFolder(path) {
        assert.equal(basename(path), assetName(version, kind))
        probe.revealed = true
      },
    },
    quarantineDmg: async (path, create) => {
      assert.equal(kind, 'dmg')
      assert.equal(basename(path), assetName(version, kind) + (create ? '.part' : ''))
      probe.quarantine = create ? 'set' : 'checked'
    },
    launch: (path) => complete('setup', path),
    replacePortable: (path) => {
      if (probe.mode === 'mixed') throw Error('Mixed folder')
      complete('portable', path)
    },
  })
require('../../desktop/main.cjs')
