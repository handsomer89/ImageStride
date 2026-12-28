// A small ICC v4 matrix/TRC display profile. The output pixels must already
// be sRGB encoded. Embedding a profile does not perform a colour conversion.
const ascii = new TextEncoder()

function localized(text) {
  const bytes = new Uint8Array(28 + text.length * 2)
  const view = new DataView(bytes.buffer)
  bytes.set(ascii.encode('mluc'))
  view.setUint32(8, 1)
  view.setUint32(12, 12)
  bytes.set(ascii.encode('enUS'), 16)
  view.setUint32(20, text.length * 2)
  view.setUint32(24, 28)
  for (let i = 0; i < text.length; i++) view.setUint16(28 + i * 2, text.charCodeAt(i))
  return bytes
}

function fixed(values, type) {
  const start = type === 'para' ? 12 : 8
  const bytes = new Uint8Array(start + 4 * values.length)
  const view = new DataView(bytes.buffer)
  bytes.set(ascii.encode(type))
  if (type === 'para') view.setUint16(8, 3)
  values.forEach((value, i) => view.setInt32(start + 4 * i, Math.round(value * 65536)))
  return bytes
}

function srgbProfile() {
  // ICC function 3 decodes the linear toe and the 2.4 power segment.
  const curve = fixed([2.4, 1 / 1.055, 0.055 / 1.055, 1 / 12.92, 0.04045], 'para')
  const white = fixed([0.9642, 1, 0.8249], 'XYZ ')
  const tags = {
    desc: localized('ImageStride sRGB'),
    cprt: localized('ImageStride CC BY-NC-SA 4.0'),
    wtpt: white,
    // Bradford adaptation of sRGB D65 (x=.3127, y=.3290) to ICC PCS D50.
    chad: fixed([
      1.047886, 0.02291877, -0.0502161,
      0.02958178, 0.99048352, -0.01707871,
      -0.00925188, 0.01507261, 0.75167813,
    ], 'sf32'),
    rXYZ: fixed([0.43604125, 0.22248454, 0.01392019], 'XYZ '),
    gXYZ: fixed([0.38511291, 0.71690508, 0.09706724], 'XYZ '),
    bXYZ: fixed([0.14304584, 0.06061038, 0.71391257], 'XYZ '),
    rTRC: curve,
    gTRC: curve,
    bTRC: curve,
  }
  const entries = Object.entries(tags)
  const tableEnd = 132 + entries.length * 12
  const aligned = (n) => Math.ceil(n / 4) * 4
  const bytes = new Uint8Array(tableEnd + entries.reduce((n, [, data]) => n + aligned(data.length), 0))
  const view = new DataView(bytes.buffer)
  view.setUint32(0, bytes.length)
  view.setUint32(8, 0x04300000)
  bytes.set(ascii.encode('mntrRGB XYZ '), 12)
  // Profile revision date is fixed across platforms and unrelated to the photo.
  view.setUint16(24, 2026)
  view.setUint16(26, 12)
  view.setUint16(28, 28)
  bytes.set(ascii.encode('acsp'), 36)
  view.setUint32(64, 1) // media-relative colorimetric
  bytes.set(white.subarray(8), 68)
  view.setUint32(128, entries.length)
  let offset = tableEnd
  entries.forEach(([name, data], i) => {
    const at = 132 + i * 12
    bytes.set(ascii.encode(name), at)
    view.setUint32(at + 4, offset)
    view.setUint32(at + 8, data.length)
    bytes.set(data, offset)
    offset += aligned(data.length)
  })
  return bytes
}

export const outputSrgbIcc = srgbProfile()

// Our one TIFF layout is shared by the renderer, proof reader and native
// export gate. Uncompressed, interleaved RGB16, no alpha or private EXIF.
// The IFD has 15 entries followed by three SHORTs and one shared RATIONAL.
export function tiffHeader(width, height) {
  const row = width * 6
  const rows = Math.min(height, Math.max(1, Math.floor(1024 * 1024 / row)))
  const count = Math.ceil(height / rows)
  const bits = 8 + 2 + 15 * 12 + 4
  const resolution = bits + 6
  const profile = resolution + 8
  const offsets = profile + outputSrgbIcc.length
  const sizes = offsets + count * 4
  const pixels = count === 1 ? offsets : sizes + count * 4
  const bytes = new Uint8Array(pixels)
  const view = new DataView(bytes.buffer)
  const short = (at, x) => view.setUint16(at, x, true)
  const long = (at, x) => view.setUint32(at, x, true)
  short(0, 0x4949)
  short(2, 42)
  long(4, 8)
  short(8, 15)
  let at = 10
  function tag(id, type, value, n = 1) {
    short(at, id)
    short(at + 2, type)
    long(at + 4, n)
    long(at + 8, value)
    at += 12
  }
  tag(256, 4, width)
  tag(257, 4, height)
  tag(258, 3, bits, 3)
  tag(259, 3, 1)
  tag(262, 3, 2)
  tag(273, 4, count === 1 ? pixels : offsets, count)
  tag(274, 3, 1)
  tag(277, 3, 3)
  tag(278, 4, rows)
  tag(279, 4, count === 1 ? row * height : sizes, count)
  tag(282, 5, resolution)
  tag(283, 5, resolution)
  tag(284, 3, 1)
  tag(296, 3, 2)
  tag(34675, 7, profile, outputSrgbIcc.length)
  for (let c = 0; c < 3; c++) short(bits + 2 * c, 16)
  long(resolution, 96)
  long(resolution + 4, 1)
  bytes.set(outputSrgbIcc, profile)
  if (count > 1) {
    for (let i = 0; i < count; i++) {
      long(offsets + 4 * i, pixels + i * rows * row)
      long(sizes + 4 * i, Math.min(rows, height - i * rows) * row)
    }
  }
  return bytes
}

export function inspectOwnTiff(bytes) {
  return inspectTiffHeader(bytes, bytes.length)
}

export function inspectTiffHeader(bytes, total) {
  if (bytes.length < 34 || !Number.isSafeInteger(total) || total < bytes.length || total > 0xffffffff) return
  // Read only the fixed width/height slots. Never follow untrusted offsets.
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length)
  const width = view.getUint32(18, true)
  const height = view.getUint32(30, true)
  if (!width || !height || width > 65535 || height > 65535 || width * height * 6 >= total) return
  const header = tiffHeader(width, height)
  if (header.length + width * height * 6 !== total || !header.every((v, i) => bytes[i] === v)) return
  return { width, height, offset: header.length }
}
