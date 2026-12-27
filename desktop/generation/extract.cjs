'use strict'

const fs = require('node:fs/promises')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { spawn } = require('node:child_process')

// The Windows toolset shipped by the project's pinned electron-builder. Only
// this binary is invoked, and only for authenticated archives from the catalog.
const digest = '223b873c50380fe9a39f1a22b6abf8d46db506e1c08d08312902f6f3cd1f7ac3'

async function checkExtractor(filename) {
  const info = await fs.lstat(filename)
  if (
    !info.isFile() ||
    info.size !== 849920 ||
    path.relative(filename, await fs.realpath(filename)) ||
    createHash('sha256')
      .update(await fs.readFile(filename))
      .digest('hex') !== digest
  )
    throw Error('解压工具校验失败，请重新安装 ImageStride。')
  return filename
}

async function prepareExtractor(appOutDir) {
  const { getPath7za } = require('app-builder-lib/out/toolsets/7zip')
  const exe = await checkExtractor(await getPath7za())
  const resources = path.join(appOutDir, 'resources')
  const licenses = path.join(resources, 'licenses', '7zip')
  await fs.mkdir(licenses, { recursive: true })
  await fs.copyFile(exe, path.join(resources, 'generation', '7za.exe'))
  for (const name of ['COPYING', 'LICENSE.txt'])
    await fs.copyFile(path.resolve(exe, '..', '..', name), path.join(licenses, name))
}

// Development uses the same verified build tool, without starting a package
// manager, contacting a binary mirror, or relying on a system installation.
async function getExtractor(resources) {
  if (resources) return checkExtractor(path.join(resources, '7za.exe'))
  const locations = [
    path.resolve(__dirname, '../../.local/builder-cache'),
    process.env.ELECTRON_BUILDER_CACHE,
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'electron-builder', 'Cache'),
  ]
  for (const location of locations) {
    if (!location || !path.isAbsolute(location)) continue
    const cache = path.join(location, '7zip@1.0.0')
    for (const dir of await fs.readdir(cache).catch(() => [])) {
      if (!/^7zip-win-x64-[a-z0-9]+$/i.test(dir)) continue
      const file = await checkExtractor(path.join(cache, dir, 'bin', '7za.exe')).catch(() => null)
      if (file) return file
    }
  }
  throw Error('开发环境缺少已校验的解压工具。请先运行 npm run pack:win。')
}

async function unpack(exe, archive, folder, signal, progress) {
  signal.throwIfAborted()
  // Keep the upstream license files and embedded libraries. Never launch the
  // upstream startup/update scripts or install any third-party node.
  const args = [
    'x',
    '-t7z',
    '-y',
    '-aoa',
    '-bso0',
    '-bse0',
    '-bsp1',
    '-o' + folder,
    '--',
    archive,
    'ComfyUI_windows_portable\\ComfyUI\\*',
    'ComfyUI_windows_portable\\python_embeded\\*',
  ]
  await new Promise((resolve, reject) => {
    const proc = spawn(exe, args, {
      cwd: folder,
      windowsHide: true,
      shell: false,
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    const cancel = () => proc.kill()
    const timeout = setTimeout(cancel, 30 * 60 * 1000)
    signal.addEventListener('abort', cancel, { once: true })
    proc.stdout.on('data', (chunk) => {
      const match = chunk
        .toString('ascii')
        .match(/(\d{1,3})%/g)
        ?.at(-1)
      if (match) progress(Math.min(100, parseInt(match, 10)))
    })
    // Wait for process close even after cancellation before cleaning the tree.
    proc.on('error', () => {})
    proc.once('close', (code) => {
      clearTimeout(timeout)
      signal.removeEventListener('abort', cancel)
      if (signal.aborted) reject(signal.reason)
      else if (code === 0) resolve()
      else reject(Error('引擎解压失败，请检查磁盘空间和目录权限后重试。'))
    })
  })
}

module.exports = { checkExtractor, prepareExtractor, getExtractor, unpack }
