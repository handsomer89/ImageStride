'use strict'

const os = require('node:os')
const { rawExtensions } = require('../raw/extensions.cjs')
const { manifest } = require('../models/manifest.cjs')

// No generic log(message), arbitrary context, stack or file paths. The same
// allow-list is used on receipt AND when rereading untrusted files for export.
const modelVersions = new Map(manifest.map((row) => [row.id, row.sha256.slice(0, 12)]))
const formats = new Set([...rawExtensions, 'jpg', 'jpeg', 'png', 'webp', 'tif', 'tiff', 'avif', 'heic', 'bmp'])
const codes = new Set([
  'Error', 'TypeError', 'RangeError', 'ReferenceError', 'SyntaxError', 'TimeoutError', 'LibRawError',
  'NotAllowedError', 'NotFoundError', 'SecurityError', 'QuotaExceededError', 'InvalidStateError',
  'DataError', 'NetworkError', 'EncodingError', 'NotReadableError', 'OperationError',
  'ENOENT', 'EACCES', 'EPERM', 'ENOMEM', 'ENOSPC', 'EROFS', 'EPIPE', 'EINVAL', 'EIO', 'EBUSY', 'EEXIST',
  'EMFILE', 'ENOTDIR', 'ETIMEDOUT', 'ECONNRESET', 'ENOTFOUND', 'ERR_CHILD_PROCESS_EXITED',
  'ERR_WORKER_UNCAUGHT_EXCEPTION', 'ERR_INVALID_DATA', 'ERR_PROCESS_START', 'ERR_INFERENCE',
  'ERR_RUNTIME', 'ERR_UNSUPPORTED', 'ERR_DEVICE', 'ERR_DEPENDENCIES', 'ERR_MEMORY', 'ERR_OPERATOR',
  'ERR_SQLITE_ERROR', 'ERR_WORKER_OUT_OF_MEMORY', 'ERR_BUFFER_TOO_LARGE',
  'abnormal-exit', 'killed', 'crashed', 'oom', 'launch-failed', 'integrity-failure', 'unknown',
])
const levels = new Map()
for (const [level, names] of Object.entries({
  fatal: 'main.crash renderer.crash gpu.crash utility.crash inference.crash raw.crash generation.crash',
  error: 'app.failed renderer.error renderer.rejection import.failed export.failed export.write.failed ' +
    'photo.failed project.load.failed project.save.failed raw.failed model.failed inference.failed ' +
    'generation.failed preview.failed vision.failed precision.failed precision.source.failed',
  warn: 'preview.limited precision.limited',
  info: 'app.start app.ready app.exit system.gpu diagnostics.enabled diagnostics.disabled import.done export.done ' +
    'raw.done inference.done vision.done precision.preview precision.output',
  debug: 'import.start export.start project.loaded',
})) for (const name of names.split(' ')) levels.set(name, level)

const enums = {
  backend: new Set(['libraw-native', 'libraw-wasm', 'CPU', 'DirectML', 'CUDA', 'CoreML', 'WebGL', 'WebGPU']),
  format: formats, code: codes,
  reason: new Set(['unavailable', 'software', 'limits', 'effects', 'device', 'disabled', 'memory', 'source', 'noise', 'model', 'unsupported']),
  noise: new Set(['classic', 'neural', 'combined']),
  task: new Set(['faces', 'matte', 'blemish', 'tone', 'detail', 'identity', 'depth', 'denoise', 'object', 'pose', 'segment']),
  profile: new Set(['auto', 'standard', 'compact']),
  platform: new Set(['win32', 'linux', 'darwin', 'other']),
  arch: new Set(['x64', 'arm64', 'ia32', 'arm', 'other']),
  vendor: new Set(['intel', 'amd', 'nvidia', 'apple', 'other', 'unknown']),
}
const bools = ['fallback', 'compact', 'recover', 'linear', 'cancelled']
const numbers = {
  ms: [0, 86400000], count: [0, 1000000], failed: [0, 1000000], fbdd: [0, 2], exitCode: [-2147483648, 4294967295],
  threads: [1, 4096], ramGiB: [0, 65536], vramGiB: [0, 65536], megapixels: [0, 1000],
}
const patterns = {
  version: /^\d{1,4}\.\d{1,4}\.\d{1,4}(?:-Release)?$/,
  electron: /^\d{1,4}\.\d{1,4}\.\d{1,4}$/,
  os: /^\d{1,5}(?:\.\d{1,5}){1,3}$/,
  driver: /^\d{1,5}(?:\.\d{1,5}){3}$/,
  cpu: /^(?:Intel|AMD|Apple|other|i[3579]-\d{4,5}[A-Z]{0,3}|Ryzen [3579] \d{4,5}[A-Z0-9]{0,3}|M[1-9])$/,
  gpu: /^(?:RTX \d{3,4}(?: Ti)?|GTX \d{3,4}(?: Ti)?|RX \d{3,4}(?: XT| XTX)?|Arc [AB]\d{3})$/,
}

// Coarse hardware families only. Never emit a host/device string, a PCI
// identifier, a serial number, or any unrecognized portion of a driver name.
function system(version, compact, profile) {
  const processors = os.cpus()
  const name = processors[0]?.model ?? ''
  const family = /Intel/i.test(name) ? 'Intel' : /AMD/i.test(name) ? 'AMD' : /Apple/i.test(name) ? 'Apple' : 'other'
  const cpu = name.match(/\b(i[3579]-\d{4,5}[A-Z]{0,3}|Ryzen [3579] \d{4,5}[A-Z0-9]{0,3}|M[1-9])\b/)?.[1] ?? family
  return {
    version, electron: process.versions.electron, platform: process.platform, arch: process.arch,
    os: os.release().match(/^\d{1,5}(?:\.\d{1,5}){1,3}/)?.[0],
    cpu, threads: processors.length, ramGiB: Math.round(os.totalmem() / 2 ** 30), compact, profile,
  }
}

function gpu(card) {
  const { driver: version, gpu: name } = card
  const driver = typeof version === 'string' && /^[a-f0-9]{16}$/i.test(version)
    ? version.match(/.{4}/g).map((part) => parseInt(part, 16)).join('.') : undefined
  return {
    vendor: card.vendor,
    gpu: typeof name === 'string'
      ? name.match(/\b((?:RTX|GTX) \d{3,4}(?: Ti)?|RX \d{3,4}(?: XTX| XT)?|Arc [AB]\d{3})\b/)?.[1]
      : undefined,
    driver,
    vramGiB: Math.round(card.vramGiB),
  }
}

function safeFields(input, fromDisk = false) {
  const out = {}
  if (!input || typeof input !== 'object') return out
  const model = input.model
  if (modelVersions.has(model)) {
    out.model = model
    const revision = modelVersions.get(model)
    if (!fromDisk || input.modelVersion === revision) out.modelVersion = revision
  }
  for (const key of Object.keys(enums)) {
    const value = input[key]
    if (enums[key].has(value)) out[key] = value
  }
  for (const key of bools) {
    const value = input[key]
    if (typeof value === 'boolean') out[key] = value
  }
  for (const key of Object.keys(numbers)) {
    const value = input[key]
    if (Number.isFinite(value) && value >= numbers[key][0] && value <= numbers[key][1]) out[key] = Math.round(value)
  }
  for (const key of Object.keys(patterns)) {
    const value = input[key]
    if (typeof value === 'string' && value.length <= 32 && patterns[key].test(value)) out[key] = value
  }
  return out
}

function parseLine(line) {
  if (!line || line.length > 1024) return
  try {
    const row = JSON.parse(line)
    if (!levels.has(row.event) || !Number.isSafeInteger(row.at) || row.at < 0 || row.at > 9e12 ||
        !Number.isSafeInteger(row.repeat) || row.repeat < 1 || row.repeat > 1000000) return
    const safe = {
      at: row.at, event: row.event, level: levels.get(row.event), repeat: row.repeat,
      ...safeFields(row, true),
    }
    // Do not copy any byte from a line with unknown fields, trailing data,
    // duplicate keys, forged severity or a different model revision.
    if (JSON.stringify(safe) === line) return safe
  } catch {}
}

function errorCode(err) {
  try {
    const code = err?.code
    if (codes.has(code)) return code
    const name = err?.name
    if (codes.has(name)) return name
  } catch {}
  return 'unknown'
}

module.exports = { safeFields, parseLine, errorCode, system, gpu, levels }
