'use strict'

// Immutable wheel-only builds. The lock is packaged inside the application,
// never fetched from a channel, inferred from a URL or supplied by a renderer.
const { createHash } = require('node:crypto')
const { execFile } = require('node:child_process')
const { promisify } = require('node:util')
const os = require('node:os')
const fs = require('node:fs/promises')
const { packs } = require('./engine-catalog.cjs')
const lock = require('./runtime-lock.json')
const sources = {
  'github.com': 'Astral · GitHub',
  'codeload.github.com': 'Comfy-Org · GitHub',
  'files.pythonhosted.org': 'PyPI',
  'download-r2.pytorch.org': 'PyTorch',
}

function build(profile, id, device, name, gib) {
  const { executable, files } = lock.profiles[profile]
  const digest = createHash('sha256')
  const parts = files.map((key, i) => {
    const [url, bytes, sha256] = lock.artifacts[key]
    const { hostname, pathname, protocol, port, username, password, search, hash } = new URL(url)
    const label = sources[hostname]
    const original = i === 1 ? 'ComfyUI-0.50.0.tar.gz' : decodeURIComponent(pathname.split('/').at(-1))
    if (!label || protocol !== 'https:' || port || username || password || search || hash ||
        !/^[a-zA-Z0-9_+.-]+$/.test(original) || !original.endsWith(i < 2 ? '.tar.gz' : '.whl') ||
        !sha256.startsWith(key) || !/^[0-9a-f]{64}$/.test(sha256) || !Number.isSafeInteger(bytes) || bytes <= 0)
      throw Error('生成引擎清单无效。')
    digest.update(JSON.stringify([url, bytes, sha256]) + '\n')
    return Object.freeze({
      id: id + '-' + key,
      file: id + '-' + key + (i < 2 ? '.tar.gz' : '.whl'),
      original,
      bytes,
      sha256,
      sources: [{ label, url, redirectHosts: i ? [] : ['release-assets.githubusercontent.com'] }],
    })
  })
  return Object.freeze({
    id, device, name, version: '0.50.0', file: 'runtime-lock.json · ' + profile,
    parts: Object.freeze(parts), sha256: digest.digest('hex'), executable,
    bytes: parts.reduce((sum, part) => sum + part.bytes, 0),
    unpacked: gib * 1024 ** 3,
    library: profile === 'mps' ? 'libtorch_cpu.dylib' : 'libtorch_cpu.so',
  })
}

const cpu = build('cpu', 'linux-cpu', 'cpu', 'Linux · CPU', 2)
const cuda = build('cuda', 'linux-cuda', 'nvidia', 'Linux · CUDA 13', 7)
const apple = build('mps', 'apple-arm64', 'mps', 'Apple Silicon', 1.5)

function platformTarget(platform = process.platform, arch = process.arch, release = os.release(), libc) {
  if (platform === 'win32' && arch === 'x64') return { rows: packs }
  if (platform === 'darwin' && arch === 'arm64') {
    const block = Number(release.split('.')[0]) >= 23 ? undefined : '生成引擎需要 macOS 14 或更高版本。'
    return { rows: [apple], block }
  }
  if (platform === 'linux' && arch === 'x64') {
    // The minimum is part of this specific CPython + manylinux wheel set.
    if (libc == null) {
      try { libc = process.report?.getReport?.()?.header?.glibcVersionRuntime } catch {}
    }
    const [major, minor] = (libc ?? '').split('.').map(Number)
    const block = major === 2 && minor >= 31 ? undefined : '生成引擎需要 glibc 2.31 或更高版本。'
    return { rows: [cuda, cpu], block }
  }
  return { rows: [cpu], block: '此系统或架构暂无兼容的生成引擎。' }
}

function parseNvidia(line) {
  // The worker uses the default CUDA device. Do not silently pick a second
  // adapter with a larger memory budget than the first.
  const fields = line.split(/\r?\n/)[0].split(',').map((v) => v.trim())
  if (fields.length !== 4 || !/^[a-z0-9][\x20-\x7e]{1,119}$/i.test(fields[0]) ||
      !/^\d{1,7}$/.test(fields[1]) || !/^\d+(?:\.\d+){1,3}$/.test(fields[2]) ||
      !/^\d+\.\d+$/.test(fields[3]) || +fields[1] === 0) return
  const [gpu, memory, driver, capability] = fields
  return { vendor: 'nvidia', gpu, driver, vramGiB: Number(memory) / 1024, capability: Number(capability) }
}

async function portableHardware(target, hardware) {
  if (!target.rows[0].parts) return hardware
  const common = { ramGiB: hardware.ramGiB, availableGiB: hardware.availableGiB, generationBlock: target.block }
  if (target.block) return common
  if (target.rows[0].device === 'mps')
    return { ...common, gpu: 'Apple Silicon', vendor: 'mps' }
  try {
    const file = '/usr/bin/nvidia-smi'
    const info = await fs.lstat(file)
    if (!info.isFile() || info.uid !== 0 || (info.mode & 0o022) || await fs.realpath(file) !== file) return common
    const { stdout } = await promisify(execFile)(file,
      ['--query-gpu=name,memory.total,driver_version,compute_cap', '--format=csv,noheader,nounits'],
      { timeout: 1800, cwd: '/usr/bin', maxBuffer: 8192, env: { PATH: '/usr/bin:/bin', LC_ALL: 'C' } })
    const card = parseNvidia(stdout)
    if (card) return { ...common, ...card, adapters: [card] }
  } catch {} // Missing or inaccessible driver. CPU remains a separate choice.
  return common
}

module.exports = { platformTarget, portableHardware, parseNvidia }
