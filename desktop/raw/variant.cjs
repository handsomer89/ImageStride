'use strict'

const nativeVersion = '0.22.3-Release'
const wasmVersion = '0.22.1-Release'

// The highlight recovery path uses a 16-bit intermediate but the returned
// display image is always an 8-bit sRGB PNG. Linear frames never enter here.
function pngVariant(decoder, version, fbdd, recover, fallback = false) {
  return { decoder, version, format: 'png', bits: 8, transfer: 'srgb', fbdd, recover, fallback }
}

function pngKey(variant) {
  // An injected reader without a native/WASM contract cannot share entries
  // with either of the application decoders.
  if (variant === undefined) return 'external:png:8:srgb'
  const { decoder, version, format, bits, transfer, fbdd, recover, fallback } = variant
  if (
    !['libraw-native', 'libraw-wasm'].includes(decoder) ||
    typeof version !== 'string' || !version || version.length > 64 ||
    format !== 'png' || bits !== 8 || transfer !== 'srgb' ||
    ![0, 1, 2].includes(fbdd) || typeof recover !== 'boolean' ||
    typeof fallback !== 'boolean' || (fallback && decoder !== 'libraw-wasm')
  ) throw Error('RAW 输出像素格式不支持')
  return JSON.stringify([decoder, version, format, bits, transfer, fbdd, recover, fallback])
}

module.exports = { nativeVersion, wasmVersion, pngVariant, pngKey }
