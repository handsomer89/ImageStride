'use strict'

const fs = require('node:fs/promises')
const path = require('node:path')

// Read selected fields only from the first 256 KiB, without decoding pixels.
// JPEG APP1 length is 16-bit. All TIFF offsets are relative to that segment.
// CIPA DC-008: https://www.cipa.jp/std/documents/e/DC-008-2012_E.pdf
const headerLimit = 256 * 1024
const signature = Buffer.from('Exif\0\0')
const mainFields = new Map([
  [0x010f, ['make', 2]],
  [0x0110, ['model', 2]],
  [0x8769, ['exif', 4]],
])
const captureFields = new Map([
  [0x829a, ['shutter', 5]],
  [0x829d, ['aperture', 5]],
  [0x8827, ['iso', 3]],
  [0x8833, ['isoLong', 4]],
  [0x9003, ['taken', 2]],
  [0x920a, ['focalLength', 5]],
  [0xa434, ['lens', 2]],
])

function label(value) {
  if (typeof value !== 'string' || value.length > 128) return
  const text = value
    .split('\0', 1)[0]
    .replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (text && text.length <= 96 && !/^(?:unknown|n\/a)$/i.test(text)) return text
}

function cameraFields(data) {
  if (!data) return {}
  const camera = {}
  for (const key of ['make', 'model']) {
    const name = label(data[key])
    if (name) camera[key] = name
  }
  const limits = { iso: 10000000, focalLength: 100000, shutter: 86400, aperture: 1024 }
  for (const [key, max] of Object.entries(limits)) {
    const n = data[key]
    if (Number.isFinite(n) && n > 0 && n <= max && (key !== 'iso' || Number.isInteger(n)))
      camera[key] = key === 'iso' ? n : Number(n.toPrecision(6))
  }
  if (typeof data.bayer === 'boolean') camera.bayer = data.bayer
  return Object.keys(camera).length ? { camera } : {}
}

function captureTime(text) {
  // Validate the civil date, but never infer a timezone or use file mtime.
  if (!text || !/^\d{4}:\d{2}:\d{2} \d{2}:\d{2}:\d{2}$/.test(text) || text.startsWith('0000')) return
  const iso = text.slice(0, 10).replaceAll(':', '-') + 'T' + text.slice(11) + '.000Z'
  const date = new Date(iso)
  if (Number.isFinite(date.valueOf()) && date.toISOString() === iso)
    return iso.slice(0, 10) + ' ' + text.slice(11)
}

async function exif(read, base, end) {
  const valid = (offset, n) => offset >= 8 && base + offset + n <= end
  const header = await read(base, 8)
  const order = header.toString('latin1', 0, 2)
  if (order !== 'II' && order !== 'MM') return {}
  const u16 = (b, i = 0) => (order === 'II' ? b.readUInt16LE(i) : b.readUInt16BE(i))
  const u32 = (b, i = 0) => (order === 'II' ? b.readUInt32LE(i) : b.readUInt32BE(i))
  if (u16(header, 2) !== 42) return {}
  const data = {}
  async function directory(offset, fields) {
    if (!valid(offset, 2)) return
    const count = u16(await read(base + offset, 2))
    if (count > 256 || !valid(offset, 2 + count * 12 + 4)) return
    for (let i = 0; i < count; i++) {
      // Inspect tag IDs before touching even the inline values. No GPS,
      // maker notes, author, serial numbers, thumbnails or chained IFDs.
      const start = base + offset + 2 + i * 12
      const descriptor = fields.get(u16(await read(start, 2)))
      if (!descriptor) continue
      const [key, type] = descriptor
      const field = await read(start + 2, 10)
      if (Object.hasOwn(data, key) || u16(field) !== type) continue
      const n = u32(field, 2)
      const value = u32(field, 6)
      if (type === 2) {
        if (!n || n > 128 || (n > 4 && !valid(value, n))) continue
        const bytes = n > 4 ? await read(base + value, n) : field.subarray(6, 6 + n)
        const text = label(bytes.toString('utf8'))
        if (text && !text.includes('\ufffd')) data[key] = text
      } else if (n === 1) {
        if (type === 3) data[key] = u16(field, 6)
        else if (type === 4) data[key] = value
        else if (type === 5 && valid(value, 8)) {
          const pair = await read(base + value, 8)
          const denominator = u32(pair, 4)
          if (denominator) data[key] = u32(pair) / denominator
        }
      }
    }
  }
  const first = u32(header, 4)
  await directory(first, mainFields)
  if (data.exif && data.exif !== first) await directory(data.exif, captureFields)
  if (!data.iso || data.iso === 65535) data.iso = data.isoLong
  const info = cameraFields(data)
  if (data.lens) info.lens = data.lens
  const taken = captureTime(data.taken)
  if (taken) info.taken = taken
  return info
}

async function jpegInfo(file, bytes) {
  const end = Math.min(bytes, headerLimit)
  async function read(offset, size) {
    if (offset < 0 || size > 128 || offset + size > end) throw Error('JPEG 元数据范围无效')
    const data = Buffer.alloc(size)
    const result = await file.read(data, 0, size, offset)
    if (result.bytesRead !== size) throw Error('JPEG 元数据不完整')
    return data
  }
  if (end < 6 || (await read(0, 2)).readUInt16BE() !== 0xffd8) return {}
  let pos = 2
  for (let i = 0; i < 96 && pos + 4 <= end; i++) {
    const marker = await read(pos, 4)
    const tag = marker[1]
    if (marker[0] !== 0xff || !tag || tag === 0xda || tag === 0xd9 || tag === 0xd8) break
    if (tag === 0xff || tag === 1 || (tag >= 0xd0 && tag <= 0xd7)) {
      pos += tag === 0xff ? 1 : 2
      continue
    }
    const size = marker.readUInt16BE(2)
    const next = pos + 2 + size
    if (size < 2 || next > end) break
    if (tag === 0xe1 && size >= 16 && (await read(pos + 4, 6)).equals(signature))
      return exif(read, pos + 10, next)
    pos = next
  }
  return {}
}

function unchanged(a, b) {
  return (
    b.isFile() &&
    a.dev === b.dev &&
    a.ino === b.ino &&
    a.size === b.size &&
    a.mtimeMs === b.mtimeMs &&
    a.ctimeMs === b.ctimeMs
  )
}

// The catalogue resolves an opaque ID to this path. No path comes from IPC.
async function inspectPhoto(filename, cachedCamera) {
  if (!path.isAbsolute(filename)) return {}
  if (process.platform === 'win32' && (!/^[a-z]:[\\/]/i.test(filename) || filename.slice(2).includes(':')))
    return {}
  const stat = await fs.lstat(filename)
  if (!stat.isFile() || stat.size > 512 * 1024 * 1024 || path.relative(filename, await fs.realpath(filename)))
    return {}
  const bytes = stat.size
  if (cachedCamera) return { bytes, ...cameraFields(cachedCamera(stat)) }
  if (!/\.jpe?g$/i.test(filename)) return { bytes }
  const file = await fs.open(filename, 'r')
  try {
    if (!unchanged(stat, await file.stat())) return {}
    const fields = await jpegInfo(file, bytes).catch(() => ({}))
    if (!unchanged(stat, await fs.lstat(filename))) return {}
    return { bytes, ...fields }
  } finally {
    await file.close()
  }
}

module.exports = { inspectPhoto }
