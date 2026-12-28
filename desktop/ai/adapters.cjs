'use strict'
const { cardRoute } = require('./providers.cjs')
const os = require('node:os')
const fs = require('node:fs/promises')
const path = require('node:path')
const child = require('node:child_process')

const GiB = 1024 ** 3
const vendors = { 0x10de: 'nvidia', 0x1002: 'amd', 0x1022: 'amd', 0x8086: 'intel' }
const integer = (n, max) => Number.isSafeInteger(n) && n >= 0 && n <= max

function parseAdapters(text) {
  let devices
  try {
    devices = JSON.parse(text)
  } catch {
    return
  }
  if (!Array.isArray(devices) || devices.length > 32) return
  const adapters = []
  const seen = new Map()
  for (const row of devices) {
    const { index, name, vendor, device, subsystem, dedicated, shared, flags = 0, driver } = row ?? {}
    if (
      !integer(index, 31) || adapters.some((a) => a.deviceId === index) ||
      !integer(vendor, 0xffff) || !integer(device, 0xffff) || !integer(subsystem, 0xffffffff) ||
      !integer(flags, 0xffffffff) ||
      !integer(dedicated, 65536 * GiB) || !integer(shared, 65536 * GiB) ||
      typeof name !== 'string' || !name.trim() || name.length > 128 || /[\x00-\x1f\x7f]/.test(name)
    ) return
    // DXGI_ADAPTER_FLAG_SOFTWARE, or Microsoft's Basic Render Driver.
    if ((flags & 2) || (vendor === 0x1414 && device === 0x8c)) continue
    // Keep a preference stable when the primary display changes DXGI order.
    // Distinguish matching PCI models by occurrence, never by display name.
    const model = [vendor, device, subsystem].map((id) => id.toString(16)).join('-')
    const ordinal = seen.get(model) ?? 0
    seen.set(model, ordinal + 1)
    adapters.push({
      key: model + '-' + ordinal,
      deviceId: index,
      vendor: vendors[vendor] ?? 'other',
      gpu: name.trim(),
      ...(typeof driver === 'string' && /^[0-9a-f]{16}$/i.test(driver) ? { driver } : {}),
      vramGiB: dedicated / GiB,
      sharedGiB: shared / GiB,
    })
  }
  // This is the order of attempts. The original deviceId must never be renumbered.
  return adapters.sort((a, b) => b.vramGiB - a.vramGiB || a.deviceId - b.deviceId)
}

async function queryAdapters() {
  if (os.platform() === 'darwin' && os.arch() === 'arm64') {
    // Core ML schedules work across the SoC. The worker also checks that
    // the shipped native binding actually exposes the provider.
    return [{ key: 'coreml', provider: 'coreml', deviceId: 0, gpu: 'Apple Silicon',
      vendor: 'apple', vramGiB: 0, sharedGiB: os.totalmem() / GiB }]
  }
  const root = process.env.SystemRoot
  if (os.platform() !== 'win32' || !root || !/^[a-z]:\\Windows$/i.test(root)) return
  const system = path.win32.join(root, 'System32')
  const file = path.win32.join(system, 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const real = await fs.realpath(file)
  const stat = await fs.lstat(file)
  if (real.toLowerCase() !== file.toLowerCase() || !stat.isFile() || stat.isSymbolicLink()) return
  // The script is bundled in app.asar. No user-provided command or path is
  // interpolated. Run off the UI thread and leave graphics drivers isolated.
  const script = await fs.readFile(path.join(__dirname, 'dxgi.ps1'), 'utf8')
  const args = ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script]
  const options = {
    windowsHide: true,
    shell: false,
    timeout: 5000,
    maxBuffer: 32768,
    encoding: 'utf8',
    cwd: system,
    env: { SystemRoot: root, WINDIR: root, PATH: system, TEMP: os.tmpdir(), TMP: os.tmpdir() },
  }
  return new Promise((resolve) => {
    child.execFile(file, args, options, (error, text) => resolve(error ? undefined : parseAdapters(text)))
  })
}

let detection
function graphicsAdapters() {
  return (detection ??= queryAdapters().catch(() => undefined))
}

function deviceOrder(adapters, preferred) {
  // Only try validated hardware. A blocked or unsupported probe means CPU.
  if (!adapters) return []
  const selected = adapters.find((a) => a.key === preferred)
  return selected ? [cardRoute(selected)] : adapters.map(cardRoute)
}

module.exports = { graphicsAdapters, deviceOrder, queryAdapters, parseAdapters }
