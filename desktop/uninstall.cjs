'use strict'

const { dirname, join, relative } = require('node:path')
const { resourceRoot } = require('./storage.cjs')
const { cache, privateCache } = require('./uninstall/cache.cjs')
const { downloads } = require('./uninstall/downloads.cjs')
const { ensure, inspect, remove, stamp } = require('./uninstall/files.cjs')
const { project, preferences, webStorage } = require('./uninstall/personal.cjs')
const { removeEngine } = require('./uninstall/engine.cjs')
const { packs } = require('./generation/engine-catalog.cjs')
const { hashFile, localPath } = require('./generation/weights/files.cjs')
const { ownedWeights } = require('./models/locations.cjs')

function options(argv, language) {
  ensure(argv.length === 2 && ['1033', '2052'].includes(language))
  const match = /^--imagestride-uninstall=([01])([01])([01])$/.exec(argv[1])
  ensure(match)
  return { caches: match[1] === '1', models: match[2] === '1', personal: match[3] === '1' }
}

function confirmation(english) {
  return {
    type: 'warning',
    title: 'ImageStride',
    message: english ? 'Permanently delete local projects and personal data?' : '永久删除本地项目和个人数据？',
    detail: english
      ? 'The project list, legacy projects and AI images, presets, workflows and settings cannot be recovered. Original and exported photos and .isproject files will be kept.'
      : '项目列表、旧库和其中的 AI 生成图、预设、工作流及设置将无法恢复。原片和导出的照片、独立项目文件将保留。',
    buttons: english ? ['Keep data', 'Permanently delete'] : ['保留数据', '永久删除'],
    cancelId: 0,
    defaultId: 0,
    noLink: true,
  }
}

async function discardAsset(file, row) {
  const info = inspect(file)
  if (!info) return false
  const observed = stamp(info)
  ensure(Number(info.size) === row.bytes && (!row.stamp || observed === row.stamp))
  const entry = { path: file, bytes: row.bytes, stamp: observed, origin: 'local' }
  if (!row.partial) ensure(await hashFile(entry) === row.sha256)
  remove(file, info)
  return true
}

// No path comes from command-line arguments or renderer IPC. Guard groups
// independently so one locked cache file won't interrupt ordinary uninstall.
async function cleanup({ profile, install, choices, confirm, session, root = profile }) {
  ensure(inspect(profile, true))
  let complete = true
  async function attempt(action) {
    try { await action() } catch { complete = false }
  }
  const personal = choices.personal && await confirm()
  if (choices.caches) {
    await attempt(() => cache(profile, attempt))
    const folders = [join(profile, 'asset-cache')]
    if (root !== profile) folders.push(join(root, 'cache'))
    for (const dir of folders) await attempt(() => privateCache(dir, true, attempt))
  }
  let removed
  if (choices.models) {
    await attempt(async () => {
      const candidates = await ownedWeights(profile, install)
      removed = new Set()
      for (const entry of candidates) await attempt(async () => {
        const file = join(entry.dir, entry.file)
        if (await discardAsset(file, entry)) removed.add(file)
      })
    })
    for (const base of new Set([profile, root])) {
      const home = join(base, 'engines')
      await attempt(() => downloads(base, attempt, discardAsset, base === profile))
      for (const pack of packs) await attempt(() => removeEngine(home, pack))
    }
  }
  if (personal) {
    await attempt(() => project(profile))
    await attempt(() => preferences(profile, removed))
    await attempt(() => webStorage(profile, session))
  }
  return complete
}

async function uninstall(app, dialog, session) {
  ensure(app.isPackaged && process.platform === 'win32')
  const language = process.env.IMAGESTRIDE_UNINSTALL
  const choices = options(process.argv, language)
  const profile = localPath(app.getPath('userData'))
  const install = dirname(process.execPath)
  ensure(!relative(profile, join(app.getPath('appData'), 'ImageStride')))
  ensure(inspect(join(install, 'Uninstall ImageStride.exe')))
  const confirm = async () => (await dialog.showMessageBox(confirmation(language === '1033'))).response === 1
  return cleanup({ profile, install, choices, confirm, session, root: resourceRoot(profile, install, true) })
}

module.exports = { uninstall, options, confirmation, cleanup }
