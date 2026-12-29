const { tr } = require('../locale.cjs')
const fs = require('node:fs/promises')
const path = require('node:path')
const { sampleFile, sameFile, unchanged } = require('./sample.cjs')

class Notice extends Error {}
const cancelled = { status: 'cancelled' }
const changed = () => new Notice('项目、原片或目录已发生变化，请重新选择')
const different = () => new Notice('同名文件的大小或抽样内容与原片不符，未更改项目')
const sameSample = (a, b) => a.size === b.size && a.digest === b.digest
const samePath = (a, b) => path.relative(a, b) === ''

// Parse the original spelling before any normalization or filesystem access.
// A Windows drive may be mapped, but a UNC/device path is never a local path.
function pathStyle(file) {
  if (typeof file !== 'string' || !file.isWellFormed() || /[\0-\x1f]|(?:^|[\\/])\.{1,2}(?:[\\/]|$)/.test(file)) return
  if (/^\/(?!\/|[a-z]:\/)/i.test(file) && !file.includes('\\')) return path.posix
  if (!/^[a-z]:[\\/]/i.test(file)) return
  const name = path.win32.normalize(file)
  if (name.length === 3) return path.win32
  const ordinary = name
    .slice(3)
    .replace(/\\$/, '')
    .split('\\')
    .every(
      (part) =>
        part &&
        !/[<>:"|?*]|[. ]$/.test(part) &&
        !/^(con|conin\$|conout\$|aux|nul|prn|clock\$|com[\d¹²³]|lpt[\d¹²³])$/i.test(
          part.split('.')[0].trim(),
        ),
    )
  if (ordinary) return path.win32
}

function localPath(file, platform) {
  if (platform != null && platform !== process.platform) return false
  return pathStyle(file) === (process.platform === 'win32' ? path.win32 : path.posix)
}

// Use an ordinary directory chosen through the native picker. A junction or
// symlink at *any* level would silently widen the scope of a folder search.
async function walkFolder(folder) {
  let cursor = path.parse(folder).root
  let info = await fs.lstat(cursor, { bigint: true })
  for (const part of folder.slice(cursor.length).split(path.sep)) {
    if (!part) continue
    cursor = path.join(cursor, part)
    info = await fs.lstat(cursor, { bigint: true })
    if (!info.isDirectory() || info.isSymbolicLink()) throw changed()
  }
  return info
}

async function folderInfo(folder) {
  const info = await walkFolder(folder)
  const real = await fs.realpath(folder)
  if (samePath(real, folder)) return { info, folder }
  // Windows may spell a parent as RUNNER~1. Only accept 8.3 directory
  // components, after independently walking both paths without links.
  if (process.platform !== 'win32' || !localPath(real)) throw changed()
  const short = folder.split(path.sep)
  const long = real.split(path.sep)
  if (short.length !== long.length || short.some((part, i) =>
    part.toLowerCase() !== long[i].toLowerCase() && !/^[^ .]{1,6}~\d+(?:\.[^ .]{1,3})?$/.test(part)
  )) throw changed()
  if (!sameFile(info, await walkFolder(real)) || !samePath(await fs.realpath(real), real)) throw changed()
  return { info, folder: real }
}

async function fileInfo(file, exactName = false) {
  const info = await fs.lstat(file, { bigint: true })
  if (!info.isFile() || info.nlink !== 1n) throw changed()
  const real = await fs.realpath(file)
  if (!samePath(real, file) || (exactName && path.basename(real) !== path.basename(file))) throw changed()
  return info
}

async function checkOldFolder(folder) {
  try {
    return await folderInfo(folder)
  } catch (err) {
    // A complete drive or parent directory may have been moved. If anything
    // still exists along the old route, do not follow a replacement junction.
    if (err.code !== 'ENOENT') throw changed()
  }
}

async function missing(file) {
  try {
    await fs.lstat(file)
    return false
  } catch (err) {
    // Permission failures and inaccessible files are not proof of a move.
    return err.code === 'ENOENT'
  }
}

async function checkedFile(file, expected, exactName = false) {
  const info = await fileInfo(file, exactName)
  if (expected && BigInt(expected.size) !== info.size) throw different()
  const sample = await sampleFile(file, info)
  if (expected && !sameSample(sample, expected)) throw different()
  if (!unchanged(info, await fileInfo(file, exactName))) throw changed()
  return { file, info, sample }
}

// Limit disk requests, yield between files and never read directory contents.
// Each candidate is derived from an existing, authorized catalog path.
async function collect(entries, task, active) {
  const results = []
  let next = 0
  async function run() {
    while (active() && next < entries.length) {
      const input = entries[next++]
      try {
        const result = await task(input)
        if (result) results.push(result)
      } catch {
        // Optional neighbours with missing, changed or unreadable files stay put.
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(3, entries.length) }, run))
  return results
}

function createRelocator(db, detach, paths, assertCurrent) {
  let closed = false
  let busy = false
  const lookup = db.prepare(
    'SELECT p.id,p.original,s.size,s.digest,o.platform FROM photos p ' +
    'LEFT JOIN original_samples_v1 s ON p.id=s.id LEFT JOIN original_platform_v1 o ON p.id=o.id WHERE p.id=?',
  )
  const replace = db.prepare('UPDATE photos SET original=? WHERE id=? AND original=?')
  const mark = db.prepare('INSERT OR REPLACE INTO original_platform_v1(id,platform) VALUES(?,?)')
  const enroll = db.prepare('INSERT INTO original_samples_v1(id,size,digest) VALUES(?,?,?)')

  function membership() {
    const row = require('../catalog-rows.cjs').readCatalog(db)
    if (!row) throw changed()
    const { active, projects } = row.library
    const project = projects.find((p) => p.id === active && !p.trashed)
    if (!project) throw changed()
    return { id: active, ids: new Set(project.photos.map((p) => p.id)) }
  }

  // Use only persisted paths, never copyOf, display names or paths submitted
  // by the renderer. A legacy row without a sample must be confirmed singly.
  async function plan(id, active) {
    const { id: project, ids } = membership()
    if (typeof id !== 'string' || !ids.has(id)) throw changed()
    const source = lookup.get(id)
    const style = pathStyle(source?.original)
    if (!style || !style.basename(source.original)) throw new Notice('请选择本机磁盘上的原片')
    const foreign = !localPath(source.original, source.platform)
    const original = style.normalize(source.original)
    const folder = style.dirname(original)
    const linked = [source]
    const nearby = new Map()
    const verified = source.digest !== null
    if (foreign && !verified) throw new Notice('这张照片缺少原片识别记录，请在原系统核对后再迁移')
    if (verified) {
      let count = 0
      for (const key of ids) {
        if (++count % 256 === 0) {
          await new Promise((resolve) => setImmediate(resolve))
          if (!active()) throw changed()
        }
        if (key === id) continue
        const row = lookup.get(key)
        if (!row || row.digest === null || pathStyle(row.original) !== style) continue
        if (foreign ? row.platform !== source.platform : !localPath(row.original, row.platform)) continue
        const file = style.normalize(row.original)
        if (style.dirname(file) !== folder) continue
        if (file === original) {
          if (sameSample(row, source)) linked.push(row)
        } else {
          if (!nearby.has(file)) nearby.set(file, [])
          nearby.get(file).push(row)
        }
      }
    }
    return { project, source, linked, nearby, folder, original, verified, style, foreign }
  }

  function checkRow(current, row) {
    const live = lookup.get(row.id)
    if (!current.ids.has(row.id) || live?.original !== row.original ||
        live.platform !== row.platform || !sameSample(live, row)) throw changed()
  }

  function commit(project, files) {
    // A file picker may outlive the original mount or project lock.
    assertCurrent?.()
    db.exec('BEGIN IMMEDIATE')
    try {
      const current = membership()
      if (current.id !== project) throw changed()
      for (const { file, rows, sample } of files) {
        for (const row of rows) {
          checkRow(current, row)
          if (replace.run(file, row.id, row.original).changes !== 1) throw changed()
          mark.run(row.id, process.platform)
          paths?.register(row.id, file)
          if (row.digest === null) enroll.run(row.id, sample.size, sample.digest)
        }
      }
      db.exec('COMMIT')
    } catch (err) {
      if (db.isTransaction) db.exec('ROLLBACK')
      throw err
    }
    for (const { rows } of files) for (const row of rows) detach(row.id)
  }

  async function run(id, dialog, win, filters, directoryPicker = false) {
    if (busy || closed) return { status: 'failed', message: '请先完成当前定位操作' }
    busy = true
    const active = () => !closed && !win?.isDestroyed?.()
    try {
      const { project, source, original, linked, nearby, verified, folder, style, foreign } = await plan(id, active)
      if (!active()) return cancelled
      const name = style.basename(original)
      const picked = await dialog.showOpenDialog(win, {
        title: tr('重新定位') + ' ' + name,
        properties: [directoryPicker ? 'openDirectory' : 'openFile', 'dontAddToRecent'],
        ...(!directoryPicker && { filters }),
      })
      if (!active() || picked.canceled || picked.filePaths?.length !== 1) return cancelled
      const input = picked.filePaths[0]
      if (!localPath(input)) throw new Notice('请选择本机磁盘上的普通照片文件')
      const pickedPath = directoryPicker ? path.join(input, name) : path.normalize(input)
      if (!localPath(pickedPath) || (directoryPicker && !samePath(path.dirname(pickedPath), input))) throw changed()
      const pickedName = path.basename(pickedPath)
      if (pickedName !== name && (foreign || process.platform !== 'win32' || pickedName.toLowerCase() !== name.toLowerCase()))
        throw new Notice('请选择与原片同名的文件')
      const { info: directory, folder: destination } = await folderInfo(path.dirname(pickedPath))
      const selected = path.join(destination, pickedName)
      // Independent projects can legitimately encounter a different file at
      // the old drive letter. A verified, explicitly chosen replacement
      // still repairs the link. Never rewrite or delete the old file.
      const checkLocal = !foreign && !(paths && verified)
      const previous = checkLocal && await checkOldFolder(folder)
      const sameFolder = previous && samePath(previous.folder, destination) && sameFile(previous.info, directory)
      const checkPrevious = checkLocal && !sameFolder
      if (checkPrevious && !(await missing(original))) throw new Notice('原位置仍有文件或无法访问，请先核对原片')
      const first = await checkedFile(selected, verified ? source : undefined, foreign)
      const offer = nearby.size > 0 && !sameFolder
      if (!active()) return cancelled
      const choice = await dialog.showMessageBox(win, {
        type: verified ? 'question' : 'warning',
        message: tr('将「{0}」重新关联到当前项目？', name),
        detail:
          (verified
            ? tr('文件大小和抽样内容一致。将更新此原片的 {0} 条照片记录，包含关联副本。', linked.length)
            : tr('这张旧照片没有识别记录，无法核对原片内容。请自行确认同名文件正确。仅更新当前一张。')) +
          '\n\n' + tr('新位置') + '  ' +
          destination +
          (offer && !foreign
            ? '\n' + tr('可同时检查同一原目录的其他记录，仅关联原位置已丢失且同名、大小与抽样内容一致的照片。')
            : '') +
          '\n' + tr('不会移动、覆盖或删除任何原片。'),
        ...(offer && {
          checkboxLabel: tr('一并检查同目录其他 {0} 张原片', nearby.size),
          checkboxChecked: directoryPicker === true,
        }),
        buttons: [tr('重新定位'), tr('取消')],
        defaultId: verified && !foreign ? 0 : 1,
        cancelId: 1,
        noLink: true,
      })
      if (!active() || choice.response !== 0) return cancelled
      const current = membership()
      if (current.id !== project) throw changed()
      checkRow(current, source)
      if (!sameFile(directory, (await folderInfo(destination)).info)) throw changed()
      if (!unchanged(first.info, await fileInfo(selected, foreign))) throw changed()
      if (checkPrevious) await checkOldFolder(folder)
      const batch = offer && choice.checkboxChecked === true
      const found = batch
        ? await collect(
            [...nearby],
            async ([old, rows]) => {
              for (const row of rows) checkRow(current, row)
              if (checkLocal && !(await missing(old))) return
              const file = path.join(destination, style.basename(old))
              if (!localPath(file) || path.dirname(file) !== destination) return
              const candidate = await checkedFile(file, undefined, foreign)
              const matching = rows.filter((row) =>
                sameSample(row, candidate.sample) && !paths?.resolve(row.id))
              if (matching.length) return { ...candidate, old, rows: matching }
            },
            active,
          )
        : []
      // The picker or a lengthy folder search may outlive a directory, a
      // removable drive or a project. Revalidate before the short transaction.
      const others = await collect(
        found,
        async (item) => {
          if (unchanged(item.info, await fileInfo(item.file, foreign)) && (!checkLocal || await missing(item.old))) return item
        },
        active,
      )
      if (!active()) return cancelled
      const final = await checkedFile(selected, first.sample, foreign)
      if (checkPrevious) await checkOldFolder(folder)
      if (!unchanged(first.info, final.info) || (checkPrevious && !(await missing(original)))) throw changed()
      if (!sameFile(directory, (await folderInfo(destination)).info)) throw changed()
      if (!active()) return cancelled
      const files = [{ ...final, rows: linked }, ...others]
      commit(project, files)
      return {
        status: 'ok',
        verified,
        originals: files.length,
        photos: files.reduce((total, item) => total + item.rows.length, 0),
        skipped: batch ? nearby.size - others.length : 0,
      }
    } catch (err) {
      return {
        status: 'failed',
        message: err instanceof Notice ? err.message : '未能核对或保存原片位置，请检查文件和目录后重试',
      }
    } finally {
      busy = false
    }
  }

  return {
    run,
    close: () => {
      closed = true
    },
  }
}

module.exports = { createRelocator, localPath, pathStyle }
