import { checkDimensions, type LinearSurface } from './surface.ts'
import { outputSrgbIcc, pngCrc } from './encode.ts'

// Narrow input contract. Never let a browser decode into an 8-bit canvas and
// silently promote samples, or assign our own sRGB primaries to another ICC.
const invalid = '需要无透明通道、非交错的 16 位 sRGB PNG 或相机 RAW'
const profile = '不支持此 PNG 的色彩信息，请使用普通导出'
async function* inflate(blob: Blob) {
  const reader = blob.stream().pipeThrough(new DecompressionStream('deflate')).getReader()
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) return
      yield value
    }
  } finally {
    await reader.cancel().catch(() => {})
  }
}

async function checkProfile(blob: Blob) {
  let index = 0
  for await (const part of inflate(blob)) {
    for (const value of part) if (value !== outputSrgbIcc[index++]) throw Error(profile)
  }
  if (index !== outputSrgbIcc.length) throw Error(profile)
}

function unfilter(row: Uint8Array, up: Uint8Array) {
  const method = row[0]
  if (method > 4) throw Error(invalid)
  if (!method) return
  for (let i = 1; i < row.length; i++) {
    const a = i > 6 ? row[i - 6] : 0
    const b = up[i]
    if (method === 1) row[i] += a
    else if (method === 2) row[i] += b
    else if (method === 3) row[i] += (a + b) >>> 1
    else {
      const c = i > 6 ? up[i - 6] : 0
      const da = Math.abs(b - c), db = Math.abs(a - c), dc = Math.abs(a + b - 2 * c)
      row[i] += da <= db && da <= dc ? a : db <= dc ? b : c
    }
  }
}

// Retain only two inflated rows and the packed 16-bit raster. Reject output
// beyond the exact declared row count even for very small compressed inputs.
async function rows(blob: Blob, width: number, height: number) {
  const data = new Uint16Array(3 * width * height)
  let row = new Uint8Array(1 + 6 * width)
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
      unfilter(row, up)
      for (let k = 1; k < row.length; k += 2) data[dst++] = row[k] * 256 + row[k + 1]
      const temp = up
      up = row
      row = temp
      offset = 0
    }
  }
  if (offset || dst !== data.length) throw Error(invalid)
  return data
}

export async function readPng16(file: Blob, width: number, height: number): Promise<LinearSurface> {
  checkDimensions(width, height)
  if (file.size < 57 || file.size > 512 * 1024 * 1024) throw Error(invalid)
  const head = new DataView(await file.slice(0, 33).arrayBuffer())
  if (
    head.getUint32(0) !== 0x89504e47 || head.getUint32(4) !== 0x0d0a1a0a ||
    head.getUint32(8) !== 13 || head.getUint32(12) !== 0x49484452 ||
    head.getUint32(16) !== width || head.getUint32(20) !== height ||
    head.getUint16(24) !== 0x1002 || head.getUint16(26) || head.getUint8(28)
  ) throw Error(invalid)
  const bytes = new Uint8Array(await file.arrayBuffer())
  const view = new DataView(bytes.buffer)
  const chunks: Blob[] = []
  let ended = false, idatEnded = false, tagged = false
  const d65 = [31270, 32900, 64000, 33000, 30000, 60000, 15000, 6000]
  const seen = new Set<string>()
  for (let at = 8; at + 12 <= bytes.length; ) {
    const size = view.getUint32(at)
    const start = at + 8
    const end = start + size
    if (end + 4 > bytes.length) throw Error(invalid)
    if (pngCrc(bytes.subarray(at + 4, end)) !== view.getUint32(end)) throw Error(invalid)
    const tag = String.fromCharCode(...bytes.subarray(at + 4, start))
    if (tag === 'IDAT') {
      if (idatEnded || chunks.length >= 65536) throw Error(invalid)
      chunks.push(file.slice(start, end))
    } else {
      if (chunks.length) idatEnded = true
      if (tag === 'IEND') {
        if (size || end + 4 !== bytes.length) throw Error(invalid)
        ended = true
        break
      }
      if (['sRGB', 'iCCP', 'gAMA', 'cHRM'].includes(tag)) {
        if (seen.has(tag) || idatEnded) throw Error(profile)
        seen.add(tag)
        if (tag === 'sRGB' || tag === 'iCCP') {
          if (tagged) throw Error(profile)
          tagged = true
          if (tag === 'sRGB') {
            if (size !== 1 || bytes[start] > 3) throw Error(profile)
          } else {
            const name = bytes.subarray(start, end).indexOf(0)
            if (name < 1 || name > 79 || size > 65536 || bytes[start + name + 1] !== 0) throw Error(profile)
            await checkProfile(file.slice(start + name + 2, end))
          }
        }
        if (tag === 'gAMA' && (size !== 4 || view.getUint32(start) !== 45455)) throw Error(profile)
        if (tag === 'cHRM' && (size !== 32 || d65.some((v, i) => v !== view.getUint32(start + 4 * i))))
          throw Error(profile)
      } else if (['cICP', 'mDCv', 'cLLi'].includes(tag)) throw Error(profile)
      else if (['tRNS', 'acTL', 'eXIf'].includes(tag) ||
        (!(bytes[at + 4] & 32) && at !== 8 && tag !== 'PLTE')) throw Error(invalid)
    }
    at = end + 4
  }
  if (!chunks.length || !ended) throw Error(invalid)
  const data = await rows(new Blob(chunks), width, height)
  return { width, height, data, scale: 1, transfer: 'srgb' }
}
