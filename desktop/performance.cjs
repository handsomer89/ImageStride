'use strict'
const os = require('node:os')
const fs = require('node:fs/promises')
const path = require('node:path').win32
const child = require('node:child_process')
const { graphicsAdapters } = require('./ai/adapters.cjs')

const GiB = 1024 ** 3

// A container can have much less headroom than its host. Respect the
// process limit when available, including an explicit zero bytes left.
function previewMemory() {
  const limit = process.constrainedMemory?.()
  const constrained = Number.isFinite(limit) && limit > 0
  const available = constrained ? process.availableMemory?.() : undefined
  const ram = Math.min(os.totalmem(), constrained ? limit : Infinity)
  const free = Math.min(ram, os.freemem(), Number.isFinite(available) && available >= 0 ? available : Infinity)
  return { ramGiB: ram / GiB, availableGiB: free / GiB }
}

// NVML is only a fallback when the cross-vendor DXGI probe is unavailable.
// Never infer a DirectML device ID from a CUDA or NVML index.
function adapter(csv) {
  if (typeof csv !== 'string') return
  const cards = new Map()
  for (const line of csv.trim().split(/\r?\n/)) {
    const match = /^(\d{1,3}), *(\d{1,7}), *([A-Za-z0-9][\x20-\x7e]{0,127})$/.exec(line.trim())
    if (!match) return
    const index = Number(match[1])
    const mib = Number(match[2])
    const gpu = match[3].trim()
    if (cards.has(index) || !mib || /^(N\/A|Unknown)$/i.test(gpu)) return
    cards.set(index, { gpu, vramGiB: mib / 1024, vendor: 'nvidia' })
  }
  const first = cards.get(0)
  if (!first) return
  for (const card of cards.values()) if (card.vramGiB < first.vramGiB) return
  return first
}

async function queryAdapter() {
  if (os.platform() !== 'win32') return
  // Do not search PATH, the project folder, the working directory or a
  // configured Python environment. Resolve only documented driver locations.
  const root = process.env.SystemRoot
  if (!root || !/^[a-z]:\\Windows$/i.test(root)) return
  const system = path.join(root, 'System32')
  const programs = path.join(path.parse(root).root, 'Program Files')
  const nv = path.join(programs, 'NVIDIA Corporation', 'NVSMI')
  for (const dir of [system, nv]) {
    const file = path.join(dir, 'nvidia-smi.exe')
    const real = await fs.realpath(file).catch(() => '')
    if (real.toLowerCase() !== file.toLowerCase()) continue
    const stat = await fs.lstat(file).catch(() => null)
    if (!stat?.isFile() || stat.isSymbolicLink()) continue
    // At most one short-lived child, even when a driver is unresponsive.
    const args = ['--query-gpu=index,memory.total,name', '--format=csv,noheader,nounits']
    const options = {
      windowsHide: true,
      shell: false,
      timeout: 1200,
      maxBuffer: 8192,
      encoding: 'utf8',
      cwd: dir,
      // NVML needs the Windows Program Files location even for the System32 binary.
      env: { SystemRoot: root, WINDIR: root, ProgramFiles: programs, PATH: system },
    }
    const output = await new Promise((resolve) => {
      child.execFile(file, args, options, (error, text) => resolve(error ? undefined : text))
    })
    return adapter(output)
  }
}

async function detectHardware(discover = graphicsAdapters) {
  const adapters = await discover()
  const first = adapters?.[0]
  const gpu = first
    ? { gpu: first.gpu, vramGiB: first.vramGiB, vendor: first.vendor, adapters }
    : adapters === undefined
      ? await queryAdapter().catch(() => undefined)
      : { adapters }
  const ramGiB = os.totalmem() / GiB
  const availableGiB = Math.min(ramGiB, os.freemem() / GiB)
  return { ramGiB, availableGiB, ...gpu }
}

const capacity = (n) => (Number.isFinite(n) && n > 0 ? n : 0)

// A preference is an upper bound. The worker pool checks live RAM again
// before reuse, and the worker checks actual device capacity and free VRAM.
function planFor(hardware, profile = 'auto') {
  const ram = capacity(hardware?.ramGiB)
  const free = Math.min(ram, capacity(hardware?.availableGiB))
  const vram = capacity(hardware?.vramGiB)
  // Windows and driver reservations can make nominal 12/16 GiB GPUs and
  // 24/32 GiB hosts report slightly less than their installed capacities.
  const floor = Math.max(5, ram * 0.2)
  const pressure = free < Math.max(8, floor + 2)
  const balanced = vram >= 11.5 && ram >= 23 && !pressure
  const fast = balanced && vram >= 15.5 && ram >= 31 && free >= Math.max(11, floor + 4)
  const requested = ['auto', 'economy', 'balanced', 'fast'].includes(profile) ? profile : 'auto'

  if (fast && (requested === 'auto' || requested === 'fast')) {
    return {
      id: 'fast',
      compact: false,
      resolution: 1024,
      cache: { mode: 'gpu', idleMs: 90000, reserveMiB: 3072 },
      recommendInt4: false,
      reason: '内存和显存充足时短时复用模型，空闲最多 90 秒。',
    }
  }
  if (balanced && requested !== 'economy') {
    return {
      id: 'balanced',
      compact: true,
      resolution: 768,
      cache: { mode: 'cpu', idleMs: 120000, reserveMiB: 2048 },
      recommendInt4: false,
      reason: '分段加载，生成后优先释放显存，内存缓存最多保留 2 分钟。',
    }
  }
  const small = pressure || vram < 7.5 || ram < 16 || (vram <= 8 && ram <= 16)
  return {
    id: 'economy',
    compact: true,
    resolution: small ? 512 : 768,
    cache: { mode: 'off', idleMs: 0, reserveMiB: 1280 },
    recommendInt4: vram > 0 && (vram <= 8 || (ram > 0 && ram <= 16)),
    reason: !vram
      ? '未确认独立显存，采用较小尺寸，不保留模型。'
      : pressure
        ? '当前可用内存较少，缩小生成尺寸，用完释放模型。'
        : '按需分段加载，生成结束即释放模型。',
  }
}

module.exports = { detectHardware, planFor, previewMemory }
