// Input is immutable scene-linear RGB16. Apply one exposure scale before
// compressing highlights. The loader, inspection view and exports share this
// reader, including the fallback PNG used by the display-only tools.
const f = Math.fround
let display
export function displayTable() {
  if (display) return display
  display = new Float32Array(65536)
  for (let i = 0; i < display.length; i++) {
    const v = i / 65535
    display[i] = 255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055)
  }
  return display
}

const shoulder = v => v > 0.48 ? f(1 - 0.52 * Math.exp((0.48 - v) / 0.52)) : v
export function rawReader(data, scale, { red = 1, green = 1, blue = 1, softGain = 1 } = {}, step = 1) {
  const table = displayTable()
  const toDisplay = v => {
    const i = Math.min(65535, v * 65535), j = Math.min(65534, i | 0)
    return f(table[j] + (table[j + 1] - table[j]) * (i - j))
  }
  const soft = v => softGain === 1 ? v : f(v * Math.sqrt(softGain / (1 + (softGain - 1) * (v / 255) ** 2)))
  red = f(red * scale)
  green = f(green * scale)
  blue = f(blue * scale)
  // Precompute the shoulder only once per possible 16-bit sample. The
  // shared gain still depends on the brightest channel of each pixel.
  const shoulderTable = (multiplier) => {
    const gain = new Float32Array(65536)
    const rolled = new Float32Array(65536)
    for (let i = 0; i < 65536; i++) {
      const v = f(i * multiplier / 65535)
      const y = shoulder(v)
      gain[i] = v > 0.48 ? f(y / v) : 1
      rolled[i] = toDisplay(y)
    }
    return { gain, rolled }
  }
  const rt = shoulderTable(red)
  const gt = green === red ? rt : shoulderTable(green)
  const bt = blue === red ? rt : blue === green ? gt : shoulderTable(blue)
  const channel = (v, gain, rolled) =>
    soft(gain === 1 ? rolled : f(0.75 * toDisplay(v * gain) + 0.25 * rolled))
  return (src, dst, i) => {
    const ri = data[src], gi = data[src + step], bi = data[src + 2 * step]
    const r = f(ri * red / 65535)
    const g = f(gi * green / 65535)
    const b = f(bi * blue / 65535)
    const gain = r >= g && r >= b ? rt.gain[ri] : g >= b ? gt.gain[gi] : bt.gain[bi]
    dst[i] = channel(r, gain, rt.rolled[ri])
    dst[i + 1] = channel(g, gain, gt.rolled[gi])
    dst[i + 2] = channel(b, gain, bt.rolled[bi])
  }
}

// Each source sample is consumed before its first byte is overwritten.
export function displayBitmap(frame) {
  const { width, height, colors, bits, data, scale } = frame
  const samples = width * height * colors
  if (![1, 3].includes(colors) || bits !== 16 || !ArrayBuffer.isView(data) || data.byteLength !== samples * 2)
    throw Error('RAW 输出像素格式不支持')
  const src = new Uint16Array(data.buffer, data.byteOffset, samples)
  const bytes = new Uint8Array(data.buffer, data.byteOffset, samples)
  const read = rawReader(src, scale, {}, colors === 1 ? 0 : 1)
  const pixel = new Float32Array(3)
  for (let i = 0; i < samples; i += colors) {
    read(i, pixel, 0)
    for (let c = 0; c < colors; c++) bytes[i + c] = Math.round(Math.round(pixel[c] * 257) / 257)
  }
  return { width, height, colors, bits: 8, data: bytes }
}
