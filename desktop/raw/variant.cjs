'use strict'

const nativeVersion = '0.22.3-Release'
const wasmVersion = '0.22.1-Release'

// Only the display PNG is cacheable. Linear frames never enter here.
function pngVariant(decoder, version, fallback = false) {
  return { decoder, version, format: 'png', bits: 8, transfer: 'srgb', fallback }
}

function pngKey(variant) {
  // An injected reader without a native/WASM contract cannot share entries
  // with either of the application decoders.
  if (variant === undefined) return 'external:png:8:srgb'
  const { decoder, version, format, bits, transfer, fallback } = variant
  if (
    !['libraw-native', 'libraw-wasm'].includes(decoder) ||
    typeof version !== 'string' || !version || version.length > 64 ||
    format !== 'png' || bits !== 8 || transfer !== 'srgb' ||
    typeof fallback !== 'boolean' || (fallback && decoder !== 'libraw-wasm')
  ) throw Error('RAW 输出像素格式不支持')
  return JSON.stringify([decoder, version, format, bits, transfer, fallback])
}

module.exports = { nativeVersion, wasmVersion, pngVariant, pngKey }
