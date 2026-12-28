import { zlibSync, unzlibSync } from 'fflate'

export type LutEdit = {
  name: string
  size: number
  sourceSize?: number
  libraryId?: string
  data: string
  strength: number
  enabled: boolean
}
export const maxCubeBytes = 16 * 1024 * 1024
const maxEdge = 65
const storedEdge = 33
const numberPattern = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i
const clamp = (x: number) => Math.max(0, Math.min(1, x))

// .cube rows advance red first, green second and blue last. Compute the lower
// corner and fractional distance once per possible byte, not once per pixel.
function axis(edge: number, stride: number, low: number, high: number, count = 256) {
  const index = new Uint32Array(count)
  const weight = new Float64Array(count)
  for (let i = 0; i < count; i++) {
    const x = clamp((i / (count - 1) - low) / (high - low)) * (edge - 1)
    const base = Math.min(edge - 2, Math.floor(x))
    index[i] = base * stride
    weight[i] = x - base
  }
  return { index, weight }
}

function interpolate(a: Float32Array, i: number, dy: number, dz: number, x: number, y: number, z: number) {
  const j = i + dy,
    k = i + dz,
    l = j + dz
  const front = a[i] + (a[i + 3] - a[i]) * x
  const back = a[k] + (a[k + 3] - a[k]) * x
  const lower = front + (a[j] + (a[j + 3] - a[j]) * x - front) * y
  const upper = back + (a[l] + (a[l + 3] - a[l]) * x - back) * y
  return lower + (upper - lower) * z
}

function reduceTable(source: Float32Array, n: number) {
  if (n <= storedEdge) return source
  const result = new Float32Array(3 * storedEdge ** 3)
  const { index, weight } = axis(n, 3, 0, 1, storedEdge)
  let dst = 0
  for (let b = 0; b < storedEdge; b++) {
    for (let g = 0; g < storedEdge; g++) {
      for (let r = 0; r < storedEdge; r++) {
        const pos = index[r] + n * (index[g] + n * index[b])
        for (let c = 0; c < 3; c++)
          result[dst++] = interpolate(source, pos + c, 3 * n, 3 * n * n, weight[r], weight[g], weight[b])
      }
    }
  }
  return result
}

// Six input limits and six channel bounds. Quantize per channel, including
// out-of-gamut values, so interpolation takes place before display clipping.
// Delta coding in separate byte planes keeps smooth 33³ grids compact.
const header = 12 * 8
function pack(table: Float32Array, domain: number[]) {
  const raw = new Uint8Array(header + table.length * 2)
  const meta = new DataView(raw.buffer)
  domain.forEach((v, i) => meta.setFloat64(i * 8, v, true))
  const count = table.length / 3
  for (let c = 0; c < 3; c++) {
    let low = Infinity,
      high = -Infinity
    for (let j = c; j < table.length; j += 3) {
      low = Math.min(low, table[j])
      high = Math.max(high, table[j])
    }
    meta.setFloat64(48 + c * 8, low, true)
    meta.setFloat64(72 + c * 8, high, true)
    let previous = 0
    for (let i = 0; i < count; i++) {
      const value = high === low ? 0 : Math.round(((table[3 * i + c] - low) * 65535) / (high - low))
      const offset = header + c * count * 2 + i
      raw[offset] = value - previous
      raw[offset + count] = (value - previous) >> 8
      previous = value
    }
  }
  const compressed = zlibSync(raw, { level: 4 })
  let binary = ''
  for (let i = 0; i < compressed.length; i += 8192)
    binary += String.fromCharCode(...compressed.subarray(i, i + 8192))
  return 'cube1.' + btoa(binary)
}

function numeric(value: string) {
  if (value.length > 64 || !numberPattern.test(value)) throw Error('需要十进制 RGB 数值')
  const result = Number(value)
  if (!Number.isFinite(result) || Math.abs(result) > 65504) throw Error('数值超出允许范围')
  return result
}

function* parseRows(text: string, fileName: string): Generator<void, LutEdit> {
  if (text.length > maxCubeBytes) throw Error('滤镜文件不能超过 16 MiB')
  const domain = [0, 0, 0, 1, 1, 1]
  const seen = new Set<string>()
  let size = 0,
    rows = 0,
    title = ''
  let table: Float32Array | undefined
  let lineNumber = 0
  // Walk the text incrementally so millions of short comment lines do not
  // create a second unbounded array of strings.
  for (const [raw] of text.matchAll(/[^\r\n]*(?:\r\n|\n|\r|$)/g)) {
    if (++lineNumber % 4096 === 0) yield
    if (raw.length > 4096 || /[\0-\x08\x0b\x0c\x0e-\x1f]/.test(raw))
      throw Error('第 ' + lineNumber + ' 行过长或包含非法字符')
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    try {
      const parts = line.split('#', 1)[0].trim().split(/\s+/)
      const key = parts[0].toUpperCase()
      if (key.startsWith('LUT_1D')) throw Error('不支持一维表或混合表，请导出独立的 3D Cube')
      if (/^[A-Z]/.test(key)) {
        if (rows) throw Error('表头只能放在颜色数据之前')
        if (seen.has(key)) throw Error('表头重复')
        seen.add(key)
        if (key === 'TITLE') {
          const match = /^TITLE\s+"([^"]*)"\s*(?:#.*)?$/i.exec(line)
          if (!match) throw Error('TITLE 需要双引号')
          title = match[1].trim()
        } else if (key === 'LUT_3D_SIZE') {
          if (parts.length !== 2 || !/^\d+$/.test(parts[1])) throw Error('LUT_3D_SIZE 需要整数')
          size = Number(parts[1])
          if (size < 2 || size > maxEdge) throw Error('支持 2 到 65 阶 3D Cube')
          table = new Float32Array(3 * size ** 3)
        } else if (key === 'DOMAIN_MIN' || key === 'DOMAIN_MAX') {
          if (parts.length !== 4 || seen.has('LUT_3D_INPUT_RANGE')) throw Error('输入范围定义无效')
          for (let i = 0; i < 3; i++) domain[(key === 'DOMAIN_MIN' ? 0 : 3) + i] = numeric(parts[i + 1])
        } else if (key === 'LUT_3D_INPUT_RANGE') {
          if (parts.length !== 3 || seen.has('DOMAIN_MIN') || seen.has('DOMAIN_MAX'))
            throw Error('输入范围定义无效')
          domain.fill(numeric(parts[1]), 0, 3)
          domain.fill(numeric(parts[2]), 3)
        } else throw Error('不支持的 Cube 表头')
        continue
      }
      if (!table) throw Error('缺少 LUT_3D_SIZE 表头')
      if (parts.length !== 3) throw Error('每行需要三个 RGB 数值')
      if (rows >= size ** 3) throw Error('颜色数据行数超过声明大小')
      for (let c = 0; c < 3; c++) table[rows * 3 + c] = numeric(parts[c])
      rows++
    } catch (error) {
      throw Error('第 ' + lineNumber + ' 行 · ' + (error as Error).message)
    }
  }
  if (!table) throw Error('缺少 LUT_3D_SIZE 表头')
  if (rows !== size ** 3) throw Error('颜色数据不完整，应有 ' + size ** 3 + ' 行，读到 ' + rows + ' 行')
  for (let c = 0; c < 3; c++) if (domain[c + 3] <= domain[c]) throw Error('每个通道的输入上限都应大于下限')
  const name = (
    title ||
    fileName
      .split(/[\\/]/)
      .pop()
      ?.replace(/\.cube$/i, '') ||
    '自定义滤镜'
  )
    .replace(/[<>\u202a-\u202e\u2066-\u2069]/g, '')
    .trim()
    .slice(0, 80)
  return {
    name: name || '自定义滤镜',
    size: Math.min(size, storedEdge),
    sourceSize: size,
    strength: 100,
    enabled: true,
    data: pack(reduceTable(table, size), domain),
  }
}

export function parseCube(text: string, fileName = ''): LutEdit {
  const parser = parseRows(text, fileName)
  let next = parser.next()
  while (!next.done) next = parser.next()
  return next.value
}

export async function readCube(file: File, signal?: AbortSignal): Promise<LutEdit> {
  signal?.throwIfAborted()
  if (!/\.cube$/i.test(file.name)) throw Error('请选择 .cube 格式的滤镜')
  if (file.size > maxCubeBytes) throw Error('滤镜文件不能超过 16 MiB')
  const bytes = await file.arrayBuffer()
  signal?.throwIfAborted()
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    throw Error('请选择 UTF-8 编码的 .cube 文本文件')
  }
  const parser = parseRows(text, file.name)
  let last = performance.now()
  for (;;) {
    signal?.throwIfAborted()
    const step = parser.next()
    if (step.done) return step.value
    if (performance.now() - last > 16) {
      await new Promise((resolve) => setTimeout(resolve, 0))
      last = performance.now()
    }
  }
}

function unpack(size: number, data: string) {
  if (!Number.isInteger(size) || size < 2 || size > storedEdge || !data.startsWith('cube1.')) return
  const count = size ** 3
  const expected = header + 6 * count
  if (data.length > 2 * expected + 128) return
  const compressed = Uint8Array.from(atob(data.slice(6)), (char) => char.charCodeAt(0))
  const raw = unzlibSync(compressed, { out: new Uint8Array(expected + 1) })
  if (raw.length !== expected) return
  // fflate's synchronous reader skips the final Adler-32 check.
  let a = 1,
    b = 0
  for (const v of raw) {
    a = (a + v) % 65521
    b = (a + b) % 65521
  }
  if (new DataView(compressed.buffer).getUint32(compressed.length - 4) !== b * 65536 + a) return
  const meta = new DataView(raw.buffer, raw.byteOffset, raw.byteLength)
  const limits = Array.from({ length: 12 }, (_, i) => meta.getFloat64(i * 8, true))
  if (limits.some((v) => !Number.isFinite(v) || Math.abs(v) > 65504)) return
  const table = new Float32Array(3 * count)
  let identity = true
  for (let c = 0; c < 3; c++) {
    if (limits[c] >= limits[c + 3] || limits[c + 6] > limits[c + 9]) return
    if (limits[c] !== 0 || limits[c + 3] !== 1) identity = false
    const low = limits[c + 6],
      step = (limits[c + 9] - low) / 65535
    let value = 0
    const stride = size ** c
    for (let i = 0; i < count; i++) {
      const offset = header + c * count * 2 + i
      value = (value + raw[offset] + (raw[offset + count] << 8)) & 65535
      const output = (low + value * step) * 255
      table[i * 3 + c] = output
      if (identity && Math.abs(output - ((Math.floor(i / stride) % size) * 255) / (size - 1)) > 0.005)
        identity = false
    }
  }
  const map = (c: number) => axis(size, 3 * size ** c, limits[c], limits[c + 3])
  return { size, table, limits, identity, red: map(0), green: map(1), blue: map(2) }
}

const tables = new Map<string, NonNullable<ReturnType<typeof unpack>>>()
function prepared(lut: LutEdit) {
  const cached = tables.get(lut.data)
  if (cached) return cached.size === lut.size ? cached : undefined
  try {
    const table = unpack(lut.size, lut.data)
    if (table) {
      if (tables.size >= 4) tables.delete(tables.keys().next().value!)
      tables.set(lut.data, table)
    }
    return table
  } catch {
    return undefined
  }
}

export { prepared as preparedLutTable }

export function validLut(lut: LutEdit) {
  return (
    !!lut &&
    typeof lut.name === 'string' &&
    typeof lut.enabled === 'boolean' &&
    Number.isFinite(lut.strength) &&
    lut.strength >= 0 &&
    lut.strength <= 100 &&
    !!prepared(lut)
  )
}

function activeTable(lut?: LutEdit) {
  if (lut?.enabled !== true || !(lut.strength > 0) || lut.strength > 100 || !Number.isFinite(lut.strength))
    return
  const table = prepared(lut)
  return table?.identity ? undefined : table
}

export const hasLut = (lut?: LutEdit) => !!activeTable(lut)

// A saved Cube uses a 16-bit table with floating-point domain bounds. Keep
// fractional coordinates through trilinear lookup, including strength blends.
export function floatLut(lut?: LutEdit) {
  if (!lut?.enabled || !lut.strength) return
  const cube = prepared(lut)
  if (!cube) throw Error('Invalid Cube')
  const { size, table, limits } = cube
  const weight = lut.strength / 100
  const dy = 3 * size, dz = dy * size
  const coord = (v: number, c: number) =>
    clamp((v / 255 - limits[c]) / (limits[c + 3] - limits[c])) * (size - 1)
  return (pixels: Float32Array, i: number) => {
    const x = coord(pixels[i], 0), y = coord(pixels[i + 1], 1), z = coord(pixels[i + 2], 2)
    const ix = Math.min(size - 2, Math.floor(x))
    const iy = Math.min(size - 2, Math.floor(y))
    const iz = Math.min(size - 2, Math.floor(z))
    const pos = 3 * ix + dy * iy + dz * iz
    for (let c = 0; c < 3; c++) {
      const color = interpolate(table, pos + c, dy, dz, x - ix, y - iy, z - iz)
      pixels[i + c] += (Math.min(255, Math.max(0, color)) - pixels[i + c]) * weight
    }
  }
}

export function applyLut(input: ImageData, lut: LutEdit): ImageData {
  const preparedLut = activeTable(lut)
  if (!preparedLut) return input
  const { red, green, blue, table, size } = preparedLut
  const weight = clamp(lut.strength / 100)
  const result = new ImageData(input.width, input.height)
  const out = result.data
  out.set(input.data)
  const dy = 3 * size,
    dz = dy * size
  for (let i = 0; i < out.length; i += 4) {
    if (!out[i + 3]) continue
    const r = out[i],
      g = out[i + 1],
      b = out[i + 2]
    const j = red.index[r] + green.index[g] + blue.index[b]
    const x = red.weight[r],
      y = green.weight[g],
      z = blue.weight[b]
    for (let c = 0; c < 3; c++) {
      const color = interpolate(table, j + c, dy, dz, x, y, z)
      const displayed = Math.max(0, Math.min(255, color))
      out[i + c] = Math.round(out[i + c] + (displayed - out[i + c]) * weight)
    }
  }
  return result
}

export function scaledLut(lut: LutEdit | undefined, percent: number): LutEdit | undefined {
  if (!lut || !(percent > 0)) return undefined
  if (percent >= 100) return lut
  return { ...lut, strength: Math.round((lut.strength * percent) / 100) }
}
