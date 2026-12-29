'use strict'

const fs = require('node:fs/promises')
const path = require('node:path')
const { createHash } = require('node:crypto')

const bigint = { bigint: true }
const missing = (e) => e.code === 'ENOENT' || e.code === 'ENOTDIR'
const same = (a, b) => !path.relative(a, b)
const inside = (a, b) => {
  const rel = path.relative(a, b)
  return rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel)
}

function localPath(dir) {
  if (
    typeof dir !== 'string' ||
    !path.isAbsolute(dir) ||
    dir.includes('\0') ||
    (process.platform === 'win32' && (!/^[a-z]:[\\/]/i.test(dir) || dir.slice(2).includes(':')))
  )
    throw Error('请选择本机的模型目录')
  return path.resolve(dir)
}

// Some Windows filesystems expose the last-write time as directory
// creation time. File creation would then invalidate the store itself.
// The volume serial + file index identify an NT directory across writes.
function directoryId(info) {
  return process.platform === 'win32' && info.ino !== 0n
    ? [info.dev, info.ino].join('/')
    : [info.dev, info.ino, info.birthtimeNs].join('/')
}
async function directoryAt(dir) {
  try {
    const info = await fs.lstat(dir, bigint)
    if (!info.isDirectory() || !same(dir, await fs.realpath(dir))) throw Error('模型目录不能是链接')
    return directoryId(info)
  } catch (e) {
    if (missing(e)) return false
    throw e
  }
}

// Creating or removing hard links changes ctime, not the underlying bytes.
const stable = stamp => stamp.split('/').filter((_, i) => i !== 3).join('/')
function token(s) {
  return [s.dev, s.ino, s.birthtimeNs, s.ctimeNs, s.mtimeNs, s.size].join('/')
}

// Comfy Desktop may hard-link cached files into its library. They are safe
// read-only inputs once verified. A writable target must own its single link.
async function inspectFile(file, local) {
  try {
    const info = await fs.lstat(file, bigint)
    if (!info.isFile() || (local && info.nlink !== 1n) || !same(file, await fs.realpath(file)))
      throw Error('模型路径不能是链接或目录')
    return { path: file, stamp: token(info), bytes: Number(info.size), origin: local ? 'local' : 'external' }
  } catch (e) {
    if (missing(e)) return
    throw e
  }
}

// Only a folder explicitly selected for its weights is eligible. Do not
// search drives, user profiles or adjacent ComfyUI installations.
async function findLibrary(root, rows) {
  for (const dir of [root, path.join(root, 'models')]) {
    if (!(await directoryAt(dir).catch(() => false))) continue
    for (const row of rows) {
      for (const folder of [row.folder, '']) {
        const entry = await inspectFile(path.join(dir, folder, row.file), false).catch(() => null)
        if (entry?.bytes === row.bytes) return dir
      }
    }
  }
  return null
}

function int4Path(cache, dir) {
  if (dir === null) return null
  const selected = localPath(dir)
  if (inside(cache, selected) || inside(selected, cache)) throw Error('请将 INT4 文件夹与软件的下载目录分开')
  return selected
}

// Only the two community weights may come from this independent folder.
// Never enumerate it or accept a VAE, runtime or arbitrary file from it.
async function int4Entries(dir, row) {
  const choices = []
  if (!dir || (row.id !== 'turbo4' && row.id !== 'text4')) return { choices }
  let error
  for (const folder of [dir, path.join(dir, row.folder)]) {
    try {
      if (!(await directoryAt(folder))) {
        if (folder === dir) return { choices, error: 'INT4 文件夹不可用，请检查磁盘或重新关联' }
        continue
      }
      const entry = await inspectFile(path.join(folder, row.file), false)
      if (!entry) continue
      if (entry.bytes !== row.bytes) error = 'INT4 文件大小不匹配，请核对文件版本'
      else choices.push({ ...entry, source: 'INT4 文件夹' })
    } catch {
      error = '无法读取 INT4 权重，请选择真实的本机目录并检查文件权限'
    }
  }
  return { choices, error }
}

async function findInt4Folder(cache, rows, selected) {
  const dir = int4Path(cache, selected)
  if (dir === null) return null
  let reason
  for (const row of rows) {
    const { choices, error } = await int4Entries(dir, row)
    if (choices.length) return dir
    reason ??= error
  }
  throw Error(reason || '未找到匹配的 INT4 主模型或编码器，请选择存放权重的文件夹')
}

// This inventory is independent of the selected inference source: an external
// library can satisfy a component while an old private download still exists.
// Both paths are derived exclusively from a validated manifest entry.
async function managedFiles(cache, row, kinds = ['file', 'partial']) {
  const items = {}
  try {
    const folder = await directoryAt(cache)
    if (!folder) return items
    const parent = await directoryAt(path.dirname(cache))
    if (!parent) return items
    for (const kind of kinds) {
      const name = kind === 'file' ? row.file : '.' + row.file + '.part'
      const file = path.join(cache, name)
      if (!same(path.dirname(file), cache) || path.basename(file) !== name) throw Error('缓存文件名无效')
      try {
        const entry = await inspectFile(file, true)
        if (entry) items[kind] = { ...entry, parent, folder }
      } catch {
        items.unsafe = true
      }
    }
  } catch {
    return { unsafe: true }
  }
  return items
}

async function checkedTarget(cache, row, kind, seen) {
  if (!seen || (kind !== 'file' && kind !== 'partial')) throw Error('请先选择具体的缓存文件')
  const current = (await managedFiles(cache, row, [kind]))[kind]
  if (
    !current ||
    current.parent !== seen.parent ||
    current.folder !== seen.folder ||
    current.path !== seen.path ||
    current.stamp !== seen.stamp
  )
    throw Error('缓存文件或目录已变化，请重新检查后再操作')
  return current
}

// The common store's remove() discards both paths. Here the user confirms
// exactly one file, so never touch the other one, even if it just appeared.
async function discardTarget(cache, row, kind, seen) {
  const current = await checkedTarget(cache, row, kind, seen)
  const last = await fs.lstat(current.path, bigint).catch(() => null)
  if (!last?.isFile() || last.nlink !== 1n || token(last) !== seen.stamp)
    throw Error('缓存文件已变化，请重新检查后再操作')
  try {
    await fs.unlink(current.path)
  } catch {
    throw Error('无法清理本机文件，请检查文件是否被占用或目录权限是否正常')
  }
}

// The same layouts are used to inventory the active store and to check
// a destination before a move. Only the flat root is ever writable.
function libraryFolders(cache, row) {
  const models = path.join(cache, 'models')
  return row.folder ? [path.join(cache, row.folder), path.join(models, row.folder), models] : []
}

async function entries(cache, fallback, row, int4Folder, policy) {
  const extra = await int4Entries(int4Folder, row)
  const choices = extra.choices
  let error = extra.error,
    received = 0
  async function add(folder) {
    try {
      if (choices.some((entry) => same(path.dirname(entry.path), folder))) return
      if (!(await directoryAt(folder))) return
      const entry = await inspectFile(path.join(folder, row.file), false)
      if (!entry) return
      if (entry.bytes !== row.bytes) error = '模型大小不匹配，请核对文件版本'
      else choices.push(entry)
    } catch {
      error = '无法安全读取模型，请检查目录和访问权限'
    }
  }
  // A selected download folder can itself contain a ComfyUI tree. Only
  // exact catalogue entries are read there. Downloads always stay flat.
  for (const folder of libraryFolders(cache, row)) await add(folder)
  const managed = await managedFiles(cache, row)
  if (managed.partial && policy && !policy.owns(managed.partial)) delete managed.partial
  if (managed.file && policy && !policy.owns(managed.file)) {
    if (managed.file.bytes === row.bytes) choices.push({ ...managed.file, origin: 'external' })
    else error = '模型大小不匹配，请核对文件版本'
    delete managed.file
  }
  if (managed.unsafe) error = '无法安全读取模型，请检查目录和访问权限'
  if (managed.file) {
    if (managed.file.bytes === row.bytes) choices.push(managed.file)
    else error = '模型大小不匹配，请核对文件版本'
  }
  // Before folder selection, one installation could use a shared library
  // and its private downloads together. Never manage files via this route.
  if (fallback) for (const folder of [fallback, ...libraryFolders(fallback, row)]) await add(folder)
  if (managed.partial && managed.partial.bytes <= row.bytes) received = managed.partial.bytes
  return { choices, error, received, managed }
}

async function hashFile(entry, signal, progress) {
  const handle = await fs.open(entry.path, 'r')
  try {
    if (token(await handle.stat(bigint)) !== entry.stamp) throw Error('模型已变更')
    const block = Buffer.allocUnsafe(Math.min(1024 * 1024, entry.bytes))
    const sha = createHash('sha256')
    let done = 0,
      last = Date.now()
    while (done < entry.bytes) {
      signal?.throwIfAborted()
      const { bytesRead } = await handle.read(block, 0, Math.min(block.length, entry.bytes - done), done)
      if (!bytesRead) throw Error('模型文件不完整')
      sha.update(block.subarray(0, bytesRead))
      done += bytesRead
      if (Date.now() - last >= 180) {
        progress?.(done)
        last = Date.now()
      }
    }
    signal?.throwIfAborted()
    if (token(await handle.stat(bigint)) !== entry.stamp || !(await unchanged(entry)))
      throw Error('模型已变更')
    return sha.digest('hex')
  } finally {
    await handle.close()
  }
}

async function unchanged(entry) {
  const current = await inspectFile(entry.path, entry.origin === 'local').catch(() => null)
  return current?.stamp === entry.stamp
}

// Check the actual cache volume (possibly not the system disk). A partially
// downloaded file may already occupy most of the necessary storage.
async function fits(cache, bytes) {
  let dir = cache
  while (!(await directoryAt(dir))) {
    const parent = path.dirname(dir)
    if (parent === dir) return false
    dir = parent
  }
  const volume = await fs.statfs(dir).catch(() => null)
  return !volume || volume.bavail * volume.bsize >= bytes
}
module.exports = {
  directoryId,
  libraryFolders,
  directoryAt,
  inspectFile,
  token,
  stable,
  inside,
  localPath,
  findLibrary,
  int4Path,
  findInt4Folder,
  entries,
  managedFiles,
  checkedTarget,
  discardTarget,
  hashFile,
  unchanged,
  fits,
}
