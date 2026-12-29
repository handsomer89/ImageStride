'use strict'

const fs = require('node:fs/promises')
const path = require('node:path')
const { createHash, randomUUID } = require('node:crypto')
const { localPath, directoryId } = require('./weights/files.cjs')

const receipt = '.imagestride-engine.json'
const retired = '.imagestride-retired.json'
const portable = 'ComfyUI_windows_portable'
const installation = (base, pack) => path.join(localPath(base), pack.id + '-' + pack.version)

// An existing Python installation or an arbitrary directory in a preferences
// file is never a candidate. Resolve only this application's fixed slots.
async function directory(folder) {
  const stat = await fs.lstat(folder, { bigint: true })
  if (!stat.isDirectory() || path.relative(folder, await fs.realpath(folder)))
    throw Error('引擎目录已变化或指向其他位置。')
  return directoryId(stat)
}

async function regular(filename) {
  const stat = await fs.lstat(filename, { bigint: true })
  if (
    !stat.isFile() ||
    stat.nlink !== 1n ||
    !stat.size ||
    path.relative(filename, await fs.realpath(filename))
  )
    throw Error('引擎文件不完整，或文件位置发生了变化。')
  return stat
}

async function small(filename, limit) {
  const stat = await regular(filename)
  if (stat.size > BigInt(limit)) throw Error('引擎文件大小异常。')
  return fs.readFile(filename)
}

// The installer authenticates the whole archive before extraction. At launch
// verify critical entry points and the identity of the large native libraries
// without re-hashing several GiB of binaries on each status refresh.
async function inspect(folder, pack) {
  const root = path.join(folder, 'ComfyUI')
  const embedded = path.join(folder, pack.parts ? 'python' : 'python_embeded')
  const python = path.join(embedded, pack.parts ? 'bin/python3.12' : 'python.exe')
  const modules = path.join(embedded, pack.parts ? 'lib/python3.12' : 'Lib', 'site-packages')
  const files = [
    path.join(root, 'comfyui_version.py'),
    path.join(root, 'comfy_extras', 'nodes_qwen.py'),
    path.join(root, 'comfy', 'quant_ops.py'),
    path.join(root, 'comfy', 'ldm', 'qwen_image21', 'model.py'),
    path.join(root, 'comfy', 'sd.py'),
    path.join(modules, 'comfy_kitchen', '__init__.py'),
    path.join(modules, 'torch', '__init__.py'),
    path.join(embedded, pack.parts ? 'lib/python3.12/encodings/__init__.py'
      : pack.id === 'amd' ? 'python312._pth' : 'python313._pth'),
  ]
  const contents = await Promise.all(files.map((file) => small(file, 4 * 1024 * 1024)))
  if (
    contents[0].toString().match(/__version__\s*=\s*["']([\d.]+)["']/)?.[1] !== pack.version ||
    !contents[1].includes('class TextEncodeQwenImage21(') ||
    !contents[1].includes('class QwenImage21Cache(') ||
    !contents[2].includes('convrot_w4a4')
  )
    throw Error('生成引擎与千问 2.1 不匹配。')
  const seal = createHash('sha256')
  for (const data of contents) seal.update(String(data.length) + ':').update(data)
  const exe = await small(python, (pack.parts ? 32 : 4) * 1024 * 1024)
  if (pack.parts && createHash('sha256').update(exe).digest('hex') !== pack.executable)
    throw Error('引擎文件校验失败。')
  seal.update(String(exe.length) + ':').update(exe)
  const libs = pack.parts
    ? pack.device === 'nvidia' ? [pack.library, 'libtorch_cuda.so'] : [pack.library]
    : ['torch_cpu.dll', pack.library]
  for (const library of libs) {
    const info = await regular(path.join(modules, 'torch', 'lib', library))
    seal.update([info.dev, info.ino, info.size, info.mtimeNs].join('/'))
  }
  return {
    root,
    python,
    ...(pack.parts && { isolated: true }),
    edition: pack.id,
    version: pack.version,
    seal: seal.digest('hex'),
  }
}

async function ownership(folder, pack, file = receipt) {
  const id = await directory(folder)
  const data = JSON.parse(await small(path.join(folder, file), 2048))
  // Windows receipts written before the split also contain birthtime.
  const legacy = process.platform === 'win32' && data.id === id + '/' + (await fs.lstat(folder, { bigint: true })).birthtimeNs
  if ((!legacy && data.id !== id) || data.sha256 !== pack.sha256) throw Error('引擎安装记录不匹配。')
  return { ...data, id }
}

async function findRuntime(base, pack) {
  const folder = installation(base, pack)
  try {
    const owner = await ownership(folder, pack)
    const runtime = await inspect(folder, pack)
    if (runtime.seal === owner.seal) return runtime
  } catch {} // Partial, replaced or inaccessible slots are never runnable.
}

async function inventory(base, pack) {
  const folder = installation(base, pack)
  try {
    await fs.lstat(folder)
  } catch (error) {
    if (error.code === 'ENOENT') return {}
    return { blocked: true }
  }
  const owned = await ownership(folder, pack).catch(() => null)
  if (!owned) {
    const old = await ownership(folder, pack, retired).catch(() => null)
    return old ? { retired: old.id } : { blocked: true }
  }
  const inspected = await inspect(folder, pack).catch(() => null)
  const runtime = inspected?.seal === owned.seal ? inspected : undefined
  return { runtime, damaged: !runtime, owner: owned.id }
}

async function discardInstallation(base, pack, expected) {
  const folder = installation(base, pack)
  const owner = await ownership(folder, pack)
  if (!expected || owner.id !== expected || path.dirname(folder) !== base)
    throw Error('引擎目录发生变化，请重新检查。')
  await fs.rm(folder, { recursive: true, maxRetries: 2 })
}

// Extract to a fresh sibling on the same volume. The slot becomes visible
// only after validation, receipt creation and a final cancellation check.
async function activate(base, pack, signal, extract) {
  const parent = await directory(base)
  const staging = await fs.mkdtemp(path.join(base, '.setup-'))
  const ticket = await directory(staging)
  const source = path.join(staging, pack.parts ? 'runtime' : portable)
  const target = installation(base, pack)
  try {
    signal.throwIfAborted()
    await extract(staging)
    signal.throwIfAborted()
    const id = await directory(source)
    const { seal } = await inspect(source, pack)
    await fs.writeFile(path.join(source, receipt), JSON.stringify({ id, sha256: pack.sha256, seal }), {
      flag: 'wx',
      mode: 0o600,
    })
    // A completed cleanup can leave private files or locked dependencies.
    // Preserve those leftovers outside the slot only when reinstalling.
    const old = await ownership(target, pack, retired).catch(() => null)
    if (old && !(await fs.lstat(path.join(target, receipt)).catch(() => null))) {
      signal.throwIfAborted()
      await fs.rename(target, target + '.preserved-' + randomUUID())
    }
    if (
      (await directory(staging)) !== ticket ||
      (await directory(base)) !== parent ||
      (await directory(source)) !== id ||
      (await fs.lstat(target).catch((e) => {
        if (e.code !== 'ENOENT') throw e
      }))
    )
      throw Error('安装目录发生变化，未覆盖原有文件。')
    signal.throwIfAborted()
    await fs.rename(source, target)
    const runtime = await findRuntime(base, pack)
    if (!runtime) {
      await discardInstallation(base, pack, id).catch(() => {})
      throw Error('生成引擎安装后校验失败。')
    }
    return runtime
  } finally {
    if (
      path.dirname(staging) === base &&
      (await directory(staging).catch(() => null)) === ticket &&
      (await directory(base).catch(() => null)) === parent
    )
      await fs.rm(staging, { recursive: true, maxRetries: 2 }).catch(() => {})
  }
}

module.exports = { receipt, retired, directory, installation, findRuntime, inventory, activate, discardInstallation }
