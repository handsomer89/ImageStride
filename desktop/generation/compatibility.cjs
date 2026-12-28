'use strict'

const os = require('node:os')
const { createHash } = require('node:crypto')
const { packs } = require('./engine-catalog.cjs')
const { manifest, required } = require('./catalog.cjs')

const labels = { nvidia: 'NVIDIA', amd: 'AMD', intel: 'Intel' }
const supported = (device, rows = packs) => device === 'cpu' || rows.some((pack) => (pack.device ?? pack.id) === device)
const windows10 = process.platform === 'win32' && Number(os.release().split('.')[2]) < 22000
const processor = os.cpus()[0]?.model ?? ''
const bytes = new Map(manifest.map((item) => [item.id, item.bytes]))
// Mirrors the shared-memory worker's minimum: the larger model, a full
// precision VAE and headroom. Temporary pressure is checked at run time.
const minimum = Object.fromEntries(
  ['turbo', 'turbo4', 'standard'].map((variant) => {
    const [model, encoder, vae] = required(variant).map((id) => bytes.get(id))
    return [variant, (Math.max(model, encoder) + 2 * vae) / 1024 ** 3 + 2]
  }),
)

function adapters(hardware) {
  if (hardware?.adapters) return hardware.adapters
  const name = hardware?.gpu ?? ''
  const vendor =
    hardware?.vendor ??
    (/nvidia|geforce|quadro/i.test(name)
      ? 'nvidia'
      : /radeon|amd/i.test(name)
        ? 'amd'
        : /intel/i.test(name)
          ? 'intel'
          : 'other')
  return [{ vendor, gpu: name }]
}

function shared(hardware, device) {
  if (device === 'mps') return true
  if (device !== 'amd' && device !== 'intel') return false
  const cards = adapters(hardware).filter((card) => card.vendor === device)
  return cards.length > 0 && cards.every((item) => item.vramGiB < 1 && item.sharedGiB > 1)
}

function limits(hardware, device, integrated) {
  if (device !== 'cpu' && !integrated) return []
  return Object.keys(minimum).filter((variant) => hardware?.ramGiB > 0 && hardware.ramGiB < minimum[variant])
}

// Match the Windows support matrices of the pinned PyTorch builds. A hardware
// match only allows setup. The local operator probe decides actual usability.
function unavailable(hardware, device) {
  if (hardware?.generationBlock) return hardware.generationBlock
  if (limits(hardware, device, shared(hardware, device)).length === 3) return '系统内存不足以加载千问模型'
  if (device === 'cpu') return ''
  if (device === 'mps') return hardware?.vendor === 'mps' ? '' : 'Apple MPS 不可用，请改用 CPU。'
  const cards = adapters(hardware).filter((item) => item.vendor === device)
  if (!cards.length) return '未检测到 ' + labels[device] + ' 显卡'
  if (device === 'nvidia') {
    if (hardware?.capability !== undefined &&
        (hardware.capability < 7.5 || Number.parseInt(hardware.driver, 10) < 580))
      return 'CUDA 13 需要兼容显卡和 580 或更高版本的驱动。'
    return ''
  }
  if (windows10) return '此后端需要 Windows 11'
  if (device === 'intel') {
    if (!cards.some((card) => /\barc\b/i.test(card.gpu))) return '当前 Intel 显卡不在 XPU 支持范围'
  } else {
    const discrete = /\b(?:RX\s*(?:9070|9060\s*XT|7900\s*XTX|7700)|PRO\s*(?:R9700|W7900))\b/i
    const apu = /Ryzen.*AI.*(?:395|390|385|375|370|365|475|470|465)\b/i
    if (!cards.some((card) => discrete.test(card.gpu)) && !apu.test(hardware?.processor ?? processor))
      return '当前 AMD 显卡不在 Windows ROCm 7.2.1 支持范围'
  }
  return ''
}

function recommended(hardware, rows = packs) {
  // Preserve the existing CUDA path on mixed systems, regardless of the
  // order in which DXGI reports a second adapter or integrated graphics.
  return rows.map((pack) => pack.device ?? pack.id).find((key) => !unavailable(hardware, key)) ?? 'cpu'
}

function signature(hardware, runtime) {
  const data = [runtime.device, runtime.seal, os.release(), adapters(hardware), processor]
  return createHash('sha256').update(JSON.stringify(data)).digest('hex')
}

function compatibility(hardware, device, runtime, saved) {
  const blocked = unavailable(hardware, device)
  if (blocked) return { reason: blocked, disabled: true }
  if (!runtime) return {}
  if (!saved || saved.signature !== signature(hardware, runtime)) return { checked: false }
  const integrated = saved.integrated === true || shared(hardware, device)
  const limited = limits(hardware, device, integrated)
  const int4 = saved.int4 === true && !limited.includes('turbo4')
  const int8 = saved.int8 === true && !limited.includes('turbo')
  const reason = typeof saved.reason === 'string' ? saved.reason.slice(0, 240) : undefined
  return {
    checked: true,
    int4,
    int8,
    integrated,
    limited,
    disabled: !int4 && !int8,
    reason: !int4 && !int8 && limited.length ? '系统内存不足以运行此设备支持的量化方案' : reason,
  }
}

function blockReason(compat, variant) {
  if (compat.disabled) return compat.reason || '当前设备不支持千问生成'
  if (!compat.checked) return '请先检查生成引擎兼容性'
  if (compat.limited?.includes(variant)) return '系统内存不足以加载所选模型'
  if (variant === 'turbo4' ? !compat.int4 : !compat.int8) return compat.reason || '当前设备不支持所选量化方案'
  return ''
}

module.exports = { supported, unavailable, recommended, compatibility, blockReason, signature, shared }
