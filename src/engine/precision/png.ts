import { checkDimensions, type LinearSurface } from './surface.ts'
import { outputSrgbIcc, pngCrc } from './encode.ts'

// Narrow input contract. Never let a browser decode into an 8-bit canvas and
// silently promote samples, or assign our own sRGB primaries to another ICC.
const invalid = '请使用非交错的 16 位 sRGB PNG（RGB 或 RGBA）'
const profile = '不支持此 PNG 的色彩信息，请使用普通导出'
function inflate(blob: Blob) {
  return blob.stream().pipeThrough(new DecompressionStream('deflate'))
}

const d65 = [31270, 32900, 64000, 33000, 30000, 60000, 15000, 6000]
async function checkProfile(tag: string, blob: Blob) {
  if (blob.size > 65536) throw Error(profile)
  const bytes = new Uint8Array(await blob.arrayBuffer())
  const view = new DataView(bytes.buffer)
  if (tag === 'sRGB' && (blob.size !== 1 || bytes[0] > 3)) throw Error(profile)
  if (tag === 'gAMA' && (blob.size !== 4 || view.getUint32(0) !== 45455)) throw Error(profile)
  if (tag === 'cHRM' && (blob.size !== 32 || d65.some((v, i) => v !== view.getUint32(4 * i)))) throw Error(profile)
  if (tag !== 'iCCP') return
  const name = bytes.indexOf(0)
  if (name < 1 || name > 79 || bytes[name + 1] !== 0) throw Error(profile)
  let index = 0
  for await (const part of inflate(blob.slice(name + 2))) {
    for (const value of part) if (value !== outputSrgbIcc[index++]) throw Error(profile)
  }
  if (index !== outputSrgbIcc.length) throw Error(profile)
}

function unfilter(row: Uint8Array, up: Uint8Array, stride: number) {
  const method = row[0]
  if (method > 4) throw Error(invalid)
  if (!method) return
  for (let i = 1; i < row.length; i++) {
    const a = i > stride ? row[i - stride] : 0
    const b = up[i]
    if (method === 1) row[i] += a
    else if (method === 2) row[i] += b
    else if (method === 3) row[i] += (a + b) >>> 1
    else {
      const c = i > stride ? up[i - stride] : 0
      const da = Math.abs(b - c), db = Math.abs(a - c), dc = Math.abs(a + b - 2 * c)
      row[i] += da <= db && da <= dc ? a : db <= dc ? b : c
    }
  }
}

// Retain only two inflated rows and the packed 16-bit raster. Reject output
// beyond the exact declared row count even for very small compressed inputs.
async function rows(blob: Blob, width: number, height: number, stride: number) {
  const data = new Uint16Array(3 * width * height)
  let row = new Uint8Array(1 + stride * width)
  let up = new Uint8Array(row.length)
  let offset = 0, dst = 0
  for await (const part of inflate(blob)) {
    for (let i = 0; i < part.length; ) {
      if (dst >= data.length) throw Error(invalid)
      const n = Math.min(row.length - offset, part.length - i)
      row.set(part.subarray(i, i + n), offset)
      i += n
      offset += n
      if (offset !== row.length) continue
      unfilter(row, up, stride)
      for (let k = 1; k < row.length; k += stride) {
        const alpha = stride === 8 ? (row[k + 6] * 256 + row[k + 7]) / 65535 : 1
        for (let c = k; c < k + 6; c += 2) {
          const code = row[c] * 256 + row[c + 1]
          data[dst++] = Math.round(65535 + (code - 65535) * alpha)
        }
      }
      const temp = up
      up = row
      row = temp
      offset = 0
    }
  }
  if (offset || dst !== data.length) throw Error(invalid)
  return data
}

// A window spans many small chunks and CRC continues across windows for a
// large IDAT. Keep slices of the file, never a second copy of the whole PNG.
async function imageData(file: Blob) {
  let base = 0, block = new Uint8Array()
  async function read(at: number, count = 1) {
    if (at + count > base + block.length) {
      base = at
      block = new Uint8Array(await file.slice(at, at + 4 * 1024 * 1024).arrayBuffer())
      if (block.length < count) throw Error(invalid)
    }
    return block.subarray(at - base)
  }
  const uint32 = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset).getUint32(0)
  const chunks: Blob[] = []
  const seen = new Set<string>()
  let idatEnded = false
  for (let at = 8; at + 12 <= file.size; ) {
    const header = await read(at, 8)
    const tag = String.fromCharCode(...header.subarray(4, 8))
    const start = at + 8, end = start + uint32(header)
    if (end + 4 > file.size) throw Error(invalid)
    let crc = 0
    for (let pos = at + 4; pos < end; ) {
      const part = (await read(pos)).subarray(0, end - pos)
      crc = pngCrc(part, crc)
      pos += part.length
    }
    if (crc !== uint32(await read(end, 4))) throw Error(invalid)
    if (tag === 'IDAT') {
      if (idatEnded || chunks.length >= 65536) throw Error(invalid)
      chunks.push(file.slice(start, end))
    } else if (tag === 'IEND') {
      if (!chunks.length || start !== end || end + 4 !== file.size) throw Error(invalid)
      return new Blob(chunks)
    } else {
      if (chunks.length) idatEnded = true
      if (['sRGB', 'iCCP', 'gAMA', 'cHRM'].includes(tag)) {
        const key = tag === 'iCCP' || tag === 'sRGB' ? 'profile' : tag
        if (seen.has(key) || idatEnded) throw Error(profile)
        seen.add(key)
        await checkProfile(tag, file.slice(start, end))
      } else if (['cICP', 'mDCv', 'cLLi'].includes(tag)) throw Error(profile)
      else if (['tRNS', 'acTL', 'eXIf'].includes(tag) ||
        (!(header[4] & 32) && at !== 8 && tag !== 'PLTE')) throw Error(invalid)
    }
    at = end + 4
  }
  throw Error(invalid)
}

export async function readPng16(file: Blob, width: number, height: number): Promise<LinearSurface> {
  checkDimensions(width, height)
  // A valid 576 MiB RGB16 export can exceed the 512 MiB import limit.
  if (file.size < 57 || file.size > 1024 ** 3) throw Error(invalid)
  const head = new DataView(await file.slice(0, 33).arrayBuffer())
  if (
    head.getUint32(0) !== 0x89504e47 || head.getUint32(4) !== 0x0d0a1a0a ||
    head.getUint32(8) !== 13 || head.getUint32(12) !== 0x49484452 ||
    head.getUint32(16) !== width || head.getUint32(20) !== height ||
    ![0x1002, 0x1006].includes(head.getUint16(24)) || head.getUint16(26) || head.getUint8(28)
  ) throw Error(invalid)
  const data = await rows(await imageData(file), width, height, head.getUint8(25) === 6 ? 8 : 6)
  return { width, height, data, scale: 1, transfer: 'srgb' }
}
