// The two denoisers and the classic filter parameters are calibrated for
// display RGB. Values are continuous on [0,255], never a byte raster. Keep
// the sensor scale / highlight shoulder separate for subsequent rendering.
const tables = new Map()
export function display16(encoding) {
  if (encoding !== 'linear' && encoding !== 'srgb') throw RangeError('Invalid RGB16 transfer')
  if (tables.has(encoding)) return tables.get(encoding)
  const table = new Float32Array(65536)
  for (let i = 0; i < table.length; i++) {
    const v = i / 65535
    table[i] = encoding === 'srgb' ? i / 257
      : 255 * (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055)
  }
  tables.set(encoding, table)
  return table
}

let inverse
export function code16(encoding) {
  if (encoding === 'srgb') return value => Math.round(257 * Math.max(0, Math.min(255, value)))
  if (encoding !== 'linear') throw RangeError('Invalid RGB16 transfer')
  if (!inverse) {
    inverse = new Float32Array(65536)
    for (let i = 0; i < inverse.length; i++) {
      const v = i / 65535
      inverse[i] = 65535 * (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
    }
  }
  const table = inverse
  return value => {
    const u = Math.max(0, Math.min(65535, value * 257))
    // Truncation is exact after bounding the index and code to RGB16.
    const j = Math.min(65534, u | 0)
    return (table[j] + (table[j + 1] - table[j]) * (u - j) + 0.5) | 0
  }
}
