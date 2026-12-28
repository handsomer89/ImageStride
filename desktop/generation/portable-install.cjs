'use strict'

const { createHash } = require('node:crypto')
const fs = require('node:fs/promises')
const { constants } = require('node:fs')
const { join } = require('node:path')
const { spawn } = require('node:child_process')
const { promisify } = require('node:util')
const { gunzip } = require('node:zlib')
const { directory } = require('./runtime.cjs')

// Read only the regular files needed from the two pinned CPython USTAR
// archives. Skip links (including python3 aliases), pip and executable tools.
// No platform tar, python, pip, package index or setup script participates.
async function bootstrap(archive, root, pack, signal) {
  const row = pack.parts[0]
  signal.throwIfAborted()
  const file = await fs.open(archive, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  let compressed
  try {
    const stat = await file.stat()
    if (!stat.isFile() || stat.nlink !== 1 || stat.size !== row.bytes) throw Error('引擎文件校验失败。')
    compressed = Buffer.allocUnsafe(row.bytes)
    let offset = 0
    while (offset < compressed.length) {
      signal.throwIfAborted()
      const { bytesRead } = await file.read(compressed, offset, compressed.length - offset)
      if (!bytesRead) throw Error('引擎文件校验失败。')
      offset += bytesRead
    }
  } finally {
    await file.close()
  }
  if (createHash('sha256').update(compressed).digest('hex') !== row.sha256)
    throw Error('引擎文件校验失败。')
  const data = await promisify(gunzip)(compressed, { maxOutputLength: 120 * 1024 ** 2 })
  const made = new Set()
  for (let pos = 0; pos < data.length && data[pos];) {
    signal.throwIfAborted()
    const field = (start, size) => data.toString('utf8', pos + start, pos + start + size).split('\0')[0]
    const prefix = field(345, 155)
    const name = (prefix ? prefix + '/' : '') + field(0, 100)
    const length = parseInt(field(124, 12), 8)
    const kind = field(156, 1)
    const offset = pos + 512
    pos = offset + Math.ceil(length / 512) * 512
    if (!Number.isSafeInteger(length) || length < 0 || pos > data.length ||
        !name.startsWith('python/') || name.includes('\\') ||
        name.split('/').some((seg) => !seg || seg === '.' || seg === '..')) throw Error('引擎解压失败。')
    if (kind === '2') continue
    if (kind !== '0') throw Error('引擎解压失败。')
    const executable = name === 'python/bin/python3.12'
    if (!executable && (!name.startsWith('python/lib/') || name.includes('/site-packages/'))) continue
    const parent = join(root, name.slice(0, name.lastIndexOf('/')))
    if (!made.has(parent)) {
      await fs.mkdir(parent, { mode: 0o700, recursive: true })
      await directory(parent)
      made.add(parent)
    }
    await fs.writeFile(join(root, name), data.subarray(offset, offset + length),
      { mode: executable ? 0o700 : 0o600, flag: 'wx' })
  }
  const python = join(root, 'python', 'bin', 'python3.12')
  if (createHash('sha256').update(await fs.readFile(python)).digest('hex') !== pack.executable)
    throw Error('引擎文件校验失败。')
  return python
}

function isolatedEnv(work) {
  return {
    PATH: '/usr/bin:/bin',
    HOME: work,
    TMPDIR: work,
    TMP: work,
    TEMP: work,
    LANG: 'C',
    LC_ALL: 'C',
    XDG_CACHE_HOME: work,
    XDG_CONFIG_HOME: work,
    HF_HUB_OFFLINE: '1',
    HF_HUB_DISABLE_TELEMETRY: '1',
    DO_NOT_TRACK: '1',
  }
}

async function unpackPortable(pack, archives, staging, resources, signal, progress) {
  const root = join(staging, 'runtime')
  await fs.mkdir(root, { mode: 0o700 })
  const python = await bootstrap(archives[0], root, pack, signal)
  const script = join(resources ?? __dirname, 'install_posix.py')
  const files = pack.parts.slice(1).map(({ bytes, sha256 }, i) => [archives[i + 1], bytes, sha256])
  signal.throwIfAborted()
  await new Promise((resolve, reject) => {
    const child = spawn(python, ['-I', '-S', '-B', '-u', script], {
      cwd: root, env: isolatedEnv(staging), shell: false, stdio: ['pipe', 'pipe', 'ignore'],
    })
    const stop = () => child.kill('SIGKILL')
    const timeout = setTimeout(stop, 30 * 60 * 1000)
    signal.addEventListener('abort', stop, { once: true })
    child.on('error', () => {})
    child.stdin.on('error', () => {})
    child.stdin.end(JSON.stringify({ files, budget: pack.unpacked - 120 * 1024 ** 2 }))
    child.stdout.on('data', (chunk) => {
      const value = Number(chunk.toString('ascii').trim().split('\n').at(-1))
      if (Number.isInteger(value) && value >= 0 && value <= 100) progress(value)
    })
    child.once('close', (code) => {
      clearTimeout(timeout)
      signal.removeEventListener('abort', stop)
      if (signal.aborted) reject(signal.reason)
      else if (code === 0) resolve()
      else reject(Error('引擎解压失败，请检查磁盘空间和目录权限后重试。'))
    })
  })
}

module.exports = { unpackPortable, isolatedEnv }
