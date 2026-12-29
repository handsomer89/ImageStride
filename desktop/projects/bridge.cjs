'use strict'

const fs = require('node:fs')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { tr } = require('../locale.cjs')
const { ensure } = require('./format.cjs')

function projectBridge(catalog, dialog, win, shell) {
  const filters = [{ name: 'ImageStride', extensions: ['isproject'] }]
  let incoming
  function receive(files) {
    if (files.length !== 1 || path.extname(files[0]).toLowerCase() !== '.isproject') return
    incoming = { file: files[0], key: randomUUID() }
    return incoming.key
  }
  async function confirm(message, detail, label) {
    const { response } = await dialog.showMessageBox(win, { type: 'warning', message, detail,
      buttons: [tr('取消'), tr(label)], cancelId: 0, defaultId: 0, noLink: true })
    return response === 1
  }
  async function perform(action, { id, name, photos, presetRevision, value } = {}) {
    if (action === 'info') return { info: catalog.info() }
    if (action === 'refresh') return { summaries: catalog.summaries() }
    if (action === 'suggest') return { draft: catalog.suggest(id, name) }
    if (action === 'directory' || action === 'browse') {
      const { filePaths, canceled } = await dialog.showOpenDialog(win, {
        title: tr('选择项目保存位置'), defaultPath: action === 'browse' ? catalog.proposedDirectory : catalog.info().directory,
        properties: ['openDirectory', 'createDirectory'],
      })
      if (canceled) return
      const directory = catalog.directory(filePaths[0], action === 'browse')
      return { directory, info: catalog.info() }
    }
    const row = id && catalog.find(id)
    if (action === 'migrate') {
      if (!await confirm(tr('将旧项目拆分为独立文件？'), tr('项目将保存到 {0}。验证完成后仍保留旧库。', catalog.info().directory), '迁移旧项目')) return
      return { snapshot: await catalog.split() }
    }
    if (action === 'legacy') return { snapshot: await catalog.openLegacy(id) }
    if (catalog.info().legacy) ensure(['open', 'incoming', 'switch', 'locate'].includes(action))
    switch (action) {
      case 'example':
        return { snapshot: await catalog.example(photos, presetRevision) }
      case 'create':
        return { snapshot: await catalog.createDraft(name, photos, presetRevision) }
      case 'incoming': {
        ensure(incoming && incoming.key === value)
        const { file } = incoming
        incoming = undefined
        return { snapshot: await catalog.open(file, undefined, presetRevision) }
      }
      case 'open':
      case 'locate':
      case 'switch': {
        if (action !== 'open') ensure(row)
        if (action === 'switch' && fs.existsSync(row.file))
          return { snapshot: await catalog.open(row.file, row, presetRevision) }
        const result = await dialog.showOpenDialog(win, { title: tr(row ? '定位项目文件' : '打开项目文件'),
          properties: ['openFile'], filters, defaultPath: catalog.info().directory })
        if (result.canceled) return
        return { snapshot: await catalog.open(result.filePaths[0], row, presetRevision) }
      }
      case 'reveal':
        ensure(row && fs.existsSync(row.file))
        shell.showItemInFolder(row.file)
        return
      case 'backup': {
        ensure(row)
        const parsed = path.parse(row.file)
        const result = await dialog.showSaveDialog(win, { title: tr('备份项目'), filters,
          defaultPath: path.join(parsed.dir, parsed.name + ' - ' + tr('备份') + '.isproject') })
        if (result.canceled || !result.filePath) return
        await catalog.backup(id, /\.isproject$/i.test(result.filePath) ? result.filePath : result.filePath + '.isproject')
        return { backedUp: true }
      }
      case 'copies': {
        const copies = catalog.copies()
        for (const [i, { file, token }] of copies.entries()) {
          const safe = catalog.checkCopy(token)
          const buttons = [tr('取消')]
          const reveal = require('../originals/relocate.cjs').localPath(file) && fs.existsSync(file)
            ? buttons.push(tr('显示位置')) - 1 : -1
          if (i + 1 < copies.length) buttons.push(tr('下一份'))
          const discard = safe ? buttons.push(tr('永久删除副本')) - 1 : -1
          const { response } = await dialog.showMessageBox(win, {
            type: safe ? 'warning' : 'info', buttons, cancelId: 0, defaultId: 0, noLink: true,
            message: tr('旧迁移副本 · {0} / {1}', i + 1, copies.length),
            detail: [file, safe ? tr('删除这份未完成迁移留下的副本？当前项目和原片将保留。')
              : tr('无法确认副本可安全删除，已保留记录。')].join('\n'),
          })
          if (response <= 0) break
          if (response === reveal) { shell.showItemInFolder(file); break }
          if (response === discard && !catalog.checkCopy(token, true))
            await dialog.showMessageBox(win, { type: 'info', message: tr('无法确认副本可安全删除，已保留记录。') })
        }
        break
      }
      case 'release':
        if (!await confirm(tr('释放旧库空间？'), tr('将再次验证所有迁移项目，然后永久移除旧库中的项目副本。独立文件、原片和个人预设将保留。'), '释放旧库空间')) return
        catalog.release()
        break
      case 'forget':
        if (!await confirm(tr('从本机列表移出项目？'), tr('项目文件和原片将保留。'), '移出列表')) return
        catalog.update(id, action)
        break
      default: catalog.update(id, action, value)
    }
    return { info: catalog.info(), summaries: catalog.summaries() }
  }
  async function upgrade() {
    try {
      await catalog.upgrade((done, total) => {
        if (!win.isDestroyed()) win.webContents.send('studio:migration', done, total)
      })
    } catch (error) {
      if (win.isDestroyed()) return
      const reason = error.code === 'ENOSPC' || error.errcode === 13 ? '磁盘空间不足，请清理空间后重试。'
        : ['EACCES', 'EPERM', 'EROFS'].includes(error.code) || error.message === '项目目录无效'
          ? '项目目录不可写，请选择其他目录。' : '请检查旧库和生成图片是否完整、可读。'
      await dialog.showMessageBox(win, { type: 'warning', message: tr('迁移未完成，旧库已保留。'),
        detail: [catalog.info().directory, tr(reason), tr('可在项目首页更改默认项目目录，再点“迁移旧项目”。')].join('\n') })
    }
  }
  let busy = false
  async function project(action, args) {
    if (busy) throw Error(tr('请先完成当前操作'))
    busy = true
    try {
      return await perform(action, args)
    } catch (error) {
      if (action === 'create' || action === 'browse') throw error
      const reason = error.code === 'EEXIST' ? '目标文件已存在，请选择其他名称。'
        : action === 'migrate' ? '迁移未完成，旧库已保留。请检查空间、权限和生成图片后重试。'
        : action === 'release' ? '未能释放旧库空间，请检查迁移项目和可用空间后重试。'
        : action === 'forget' ? '请先完成迁移并释放旧库空间。'
        : '请检查项目是否完整、可写、已在别处打开或与列表中的项目重复。'
      await dialog.showMessageBox(win, { type: 'error', message: tr('项目操作失败'), detail: tr(reason) })
    } finally { busy = false }
  }
  return { receive, project, upgrade }
}
module.exports = { projectBridge }
