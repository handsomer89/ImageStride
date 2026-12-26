'use strict'

const fs = require('node:fs/promises')
const path = require('node:path')
const { homedir } = require('node:os')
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

async function directoryAt(dir) {
  try {
    const info = await fs.lstat(dir, bigint)
    if (!info.isDirectory() || !same(dir, await fs.realpath(dir))) throw Error('模型目录不能是链接')
    return [info.dev, info.ino, info.birthtimeNs].join('/')
  } catch (e) {
    if (missing(e)) return false
    throw e
  }
}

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

function adjacent(runtimeRoot) {
  if (!runtimeRoot) return []
  const root = localPath(runtimeRoot)
  const folders = [path.join(root, 'models')]
  const installs = path.dirname(path.dirname(root))
  if (path.basename(installs).toLowerCase() === 'comfyui-installs')
    folders.push(path.join(path.dirname(installs), 'ComfyUI-Shared', 'models'))
  return folders
}

function candidates(cache) {
  const roots = [homedir(), path.parse(cache).root]
  if (process.platform === 'win32') roots.push('C:\\', 'D:\\', 'E:\\', 'F:\\')
  const folders = []
  for (const root of new Set(roots)) {
    folders.push(
      path.join(root, 'Comfy-Desktop', 'ComfyUI-Shared', 'models'),
      path.join(root, 'ComfyUI', 'models'),
      path.join(root, 'ComfyUI_windows_portable', 'ComfyUI', 'models'),
    )
  }
  folders.push(path.join(homedir(), 'Documents', 'ComfyUI', 'models'))
  return folders
}

// Probe only exact catalogue entries. Never enumerate user folders, custom
// node paths, workflows, images or existing ComfyUI settings.
async function findLibrary(cache, rows, selected, runtimeRoot) {
  if (selected === null) return null
  const automatic = selected === undefined
  const nearby = automatic ? adjacent(runtimeRoot) : []
  const roots = automatic ? new Set([...nearby, ...candidates(cache)]) : [localPath(selected)]
  let best = null,
    score = 0
  for (const root of roots) {
    const folders = automatic
      ? [root]
      : [
          root,
          path.join(root, 'models'),
          path.join(root, 'ComfyUI-Shared', 'models'),
          path.join(root, 'ComfyUI', 'models'),
        ]
    for (const dir of folders) {
      if (inside(cache, dir) || inside(dir, cache)) continue
      if (!(await directoryAt(dir).catch(() => false))) continue
      let found = 0
      const complete = new Set()
      for (const row of rows) {
        const folder = path.join(dir, row.folder)
        if (!(await directoryAt(folder).catch(() => false))) continue
        const candidate = await inspectFile(path.join(folder, row.file), false).catch(() => null)
        if (candidate?.bytes === row.bytes) {
          complete.add(row.id)
          found += 10
        } else if (candidate) found++
      }
      const int8 = complete.has('text') && (complete.has('turbo') || complete.has('standard'))
      const int4 = complete.has('text4') && complete.has('turbo4')
      if (complete.has('vae') && (int8 || int4)) {
        if (nearby.includes(dir) || complete.size === rows.length) return dir
        found += int8 ? (complete.has('turbo') ? 100 : 90) : 80
      }
      if (found > score) {
        best = dir
        score = found
      }
    }
  }
  return best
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

async function entries(cache, external, row, int4Folder) {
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
  if (external) await add(path.join(external, row.folder))
  const managed = await managedFiles(cache, row)
  if (managed.unsafe) error = '无法安全读取模型，请检查目录和访问权限'
  if (managed.file) {
    if (managed.file.bytes === row.bytes) choices.push(managed.file)
    else error = '模型大小不匹配，请核对文件版本'
  }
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
      signal.throwIfAborted()
      const { bytesRead } = await handle.read(block, 0, Math.min(block.length, entry.bytes - done), done)
      if (!bytesRead) throw Error('模型文件不完整')
      sha.update(block.subarray(0, bytesRead))
      done += bytesRead
      if (Date.now() - last >= 180) {
        progress(done)
        last = Date.now()
      }
    }
    signal.throwIfAborted()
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
