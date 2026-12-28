'use strict'

// The WASM heap is little-endian. Transfer only LibRaw's final, oriented RGB
// raster, never a view into its heap or a Node slab. No camera path crosses IPC.
function linearFrame({ width, height, colors, bits, data }, fbdd, recover) {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) ||
    width <= 0 || height <= 0 || width > 65535 || height > 65535 ||
    width * height > 96_000_000 || colors !== 3 || bits !== 16 ||
    !ArrayBuffer.isView(data) || data.byteLength !== width * height * 6)
    throw Error('RAW 线性数据与请求不符')
  return {
    width, height, channels: 3, stride: width * 6,
    format: 'rgb16le', colorSpace: 'linear-srgb', orientation: 1,
    variant: { fbdd, recover }, scale: recover ? 2 : 1,
    data: new Uint8Array(data.buffer, data.byteOffset, data.byteLength).slice().buffer,
  }
}

module.exports = { linearFrame }
