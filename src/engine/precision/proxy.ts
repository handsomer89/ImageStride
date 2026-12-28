import { checkSurface, type LinearSurface } from './surface.ts'

// A camera-oriented, uncropped proxy. RGB is linear, including for PNG.
// transfer and scale specify how to reconstruct the renderer's RGB16 codes.
// Use portable binary16 bits so older JS hosts need no Float16Array shim.
export type HalfProxy = Omit<LinearSurface, 'data'> & {
  half: Uint16Array
  residual: Uint16Array
}

type Codec = {
  encode: Uint32Array
  first: Uint16Array
  linear?: Float64Array
}
const codecs = new Map<1 | 2 | 'srgb', Codec>()

// Only nonnegative IEEE 754 binary16 values from zero through 2.0 occur.
function halfValue(bits: number) {
  const exponent = bits >>> 10
  return exponent === 0 ? bits * 2 ** -24 : (1024 + (bits & 1023)) * 2 ** (exponent - 25)
}

// Round towards zero. Even the widest half bin below white contains at
// most 32 distinct input codes. Five bits per channel recover the exact
// offset from that bin's first code. Three offsets share one 16-bit word.
function codec({ scale, transfer }: Pick<LinearSurface, 'scale' | 'transfer'>): Codec {
  const key = transfer ?? scale
  const cached = codecs.get(key)
  if (cached) return cached
  const encode = new Uint32Array(65536)
  const first = new Uint16Array((scale === 1 ? 0x3c00 : 0x4000) + 1)
  const linear = transfer ? new Float64Array(65536) : undefined
  let bits = 0
  let next = halfValue(1)
  for (let i = 0; i < 65536; i++) {
    const u = i / 65535
    let value = u * scale
    if (linear) {
      value = u <= 0.04045 ? u / 12.92 : ((u + 0.055) / 1.055) ** 2.4
      linear[i] = value
    }
    if (value >= next) {
      do {
        bits++
        next = halfValue(bits + 1)
      } while (value >= next)
      first[bits] = i
    }
    const offset = i - first[bits]
    if (offset > 31) throw RangeError('Proxy half-bin overflow')
    encode[i] = (bits << 5) | offset
  }
  const result = { encode, first, linear }
  codecs.set(key, result)
  return result
}

function srgbCode(value: number) {
  const u = value <= 0.0031308 ? value * 12.92 : 1.055 * value ** (1 / 2.4) - 0.055
  return Math.round(65535 * u)
}

export function makeProxy(input: LinearSurface, maxEdge: number): HalfProxy {
  checkSurface(input)
  if (!Number.isSafeInteger(maxEdge) || maxEdge < 1 || maxEdge > 65535)
    throw RangeError('Invalid proxy edge')
  const { width: w, height: h, data, scale, transfer, protect } = input
  const ratio = Math.min(1, maxEdge / Math.max(w, h))
  const width = Math.max(1, Math.round(w * ratio))
  const height = Math.max(1, Math.round(h * ratio))
  const half = new Uint16Array(3 * width * height)
  const residual = new Uint16Array(width * height)
  const { encode, linear } = codec(input)
  let i = 0, pixel = 0
  function store(r: number, g: number, b: number) {
    const red = encode[r], green = encode[g], blue = encode[b]
    half[i++] = red >>> 5
    half[i++] = green >>> 5
    half[i++] = blue >>> 5
    residual[pixel++] = (red & 31) | ((green & 31) << 5) | ((blue & 31) << 10)
  }
  if (width === w && height === h) {
    for (let j = 0; j < data.length; j += 3) store(data[j], data[j + 1], data[j + 2])
  } else {
    // Measure overlap on an integer grid. Each destination footprint has
    // area w*h, including at the right and bottom edges. For RAW the linear
    // scale cancels, and even the largest weighted code sum fits in 53 bits.
    const area = w * h
    for (let y = 0; y < height; y++) {
      const top = y * h, bottom = top + h
      for (let x = 0; x < width; x++) {
        const left = x * w, right = left + w
        let r = 0, g = 0, b = 0
        for (let sy = Math.floor(top / height); sy * height < bottom; sy++) {
          const wy = Math.min(bottom, (sy + 1) * height) - Math.max(top, sy * height)
          for (let sx = Math.floor(left / width); sx * width < right; sx++) {
            const wx = Math.min(right, (sx + 1) * width) - Math.max(left, sx * width)
            const weight = wx * wy
            const j = (sy * w + sx) * 3
            r += (linear ? linear[data[j]] : data[j]) * weight
            g += (linear ? linear[data[j + 1]] : data[j + 1]) * weight
            b += (linear ? linear[data[j + 2]] : data[j + 2]) * weight
          }
        }
        if (linear) store(srgbCode(r / area), srgbCode(g / area), srgbCode(b / area))
        else store(Math.round(r / area), Math.round(g / area), Math.round(b / area))
      }
    }
  }
  return { width, height, scale, transfer, protect, half, residual }
}

// Decode into a disposable, renderer-owned proxy. No retained Float32
// raster, source reference or separate validation scan.
export function readProxy(proxy: HalfProxy): LinearSurface {
  const { width, height, scale, transfer, protect, half, residual } = proxy
  const meta = { width, height, scale, transfer, protect }
  checkSurface({ ...meta, data: half })
  if (!(residual instanceof Uint16Array) || residual.length !== width * height)
    throw RangeError('Invalid proxy layout')
  const { first, encode } = codec(proxy)
  const data = new Uint16Array(half.length)
  for (let p = 0, i = 0; p < residual.length; p++) {
    const word = residual[p]
    if (word & 0x8000) throw RangeError('Invalid proxy sample')
    for (let c = 0; c < 3; c++, i++) {
      const bits = half[i]
      const offset = (word >>> (5 * c)) & 31
      const code = first[bits] + offset
      if (encode[code] !== (bits << 5) + offset) throw RangeError('Invalid proxy sample')
      data[i] = code
    }
  }
  return { ...meta, data }
}
