'use strict'

// LibRaw gives us a linear, 16-bit native-endian raster at -1 EV. Reverse
// that offset below the shoulder. The shoulder is C1 continuous at its
// knee, so unclipped midtones retain their exposure and light surfaces roll
// into display white instead of being capped independently at the old peak.
const knee = 0.48
function shoulder(x) {
  return x <= knee ? x : 1 - (1 - knee) * Math.exp((knee - x) / (1 - knee))
}
function encode(linear) {
  const srgb = linear <= 0.0031308 ? 12.92 * linear : 1.055 * linear ** (1 / 2.4) - 0.055
  return Math.round(255 * srgb)
}
function highlightTable() {
  const table = new Uint8Array(65536)
  for (let i = 0; i < table.length; i++) {
    const x = (i * 2) / 65535
    table[i] = encode(shoulder(x))
  }
  return table
}

function reserveHeadroom(decoder) {
  decoder.setOutputBps(16)
  decoder.setGamma(0, 1)
  decoder.setGamma(1, 1)
  decoder.setBright(0.5)
  decoder.setHighlight(2)
}

// The transferred LibRaw bitmap belongs to this one-shot worker. Fold the
// result into its own first half to avoid an additional full-size RGB copy.
// WebAssembly's 16-bit output is little-endian.
function rollHighlights(frame) {
  const { data, width, height, colors, bits } = frame
  const samples = width * height * colors
  if (![1, 3].includes(colors) || bits !== 16 || data.byteLength !== samples * 2 || !ArrayBuffer.isView(data))
    throw Error('RAW 高光处理需要 16 位像素')
  const values = new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
  const lut = highlightTable()
  if (colors === 1) {
    for (let i = 0, j = 0; i < samples; i++, j += 2) values[i] = lut[values[j] | (values[j + 1] << 8)]
  } else {
    // A per-channel curve alone would drain the pink from a bright petal.
    // Share the gain of the brightest channel while retaining a little of
    // the independent roll-off to contain colour noise near clipping.
    const gain = new Float32Array(65536)
    const display = new Uint8Array(65536)
    for (let i = 0; i < 65536; i++) {
      const v = (2 * i) / 65535
      gain[i] = v > knee ? (2 * shoulder(v)) / v : 2
      display[i] = encode(i / 65535)
    }
    for (let i = 0, j = 0; i < samples; i += 3, j += 6) {
      const r = values[j] | (values[j + 1] << 8)
      const g = values[j + 2] | (values[j + 3] << 8)
      const b = values[j + 4] | (values[j + 5] << 8)
      const scale = gain[Math.max(r, g, b)]
      if (scale === 2) {
        values[i] = lut[r]
        values[i + 1] = lut[g]
        values[i + 2] = lut[b]
      } else {
        values[i] = (3 * display[Math.round(scale * r)] + lut[r] + 2) >> 2
        values[i + 1] = (3 * display[Math.round(scale * g)] + lut[g] + 2) >> 2
        values[i + 2] = (3 * display[Math.round(scale * b)] + lut[b] + 2) >> 2
      }
    }
  }
  return { width, height, colors, bits: 8, data: values.subarray(0, samples) }
}
module.exports = { reserveHeadroom, rollHighlights, highlightTable }
