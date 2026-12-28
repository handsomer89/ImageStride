'use strict'

const { maxLinearBytes } = require('./linear-limit.mjs')

// Standalone builds share the native frame's photometric convention. Neither
// auto-brightening nor the ordinary protected PNG's -1 EV belongs on this wire.
const { parentPort, workerData } = require('node:worker_threads')
const { readFile } = require('node:fs/promises')
const { pathToFileURL } = require('node:url')
const { cameraSummary } = require('./camera.cjs')

async function decode({ file, fbdd, recover }) {
  const { LibRaw } = await import(pathToFileURL(require.resolve('@colorhythm/libraw-wasm')).href)
  await LibRaw.initialize()
  const decoder = new LibRaw()
  try {
    await decoder.waitUntilReady()
    const bytes = await readFile(file)
    decoder.open(bytes.byteLength === bytes.buffer.byteLength ? bytes.buffer : Uint8Array.from(bytes).buffer)
    if (decoder.getRawWidth() * decoder.getRawHeight() * 14 + bytes.length >= 2 ** 31)
      throw Error('RAW 像素尺寸超出解码器可用内存')
    const camera = cameraSummary(decoder)
    if (fbdd && camera?.bayer === false) throw Error('此 RAW 格式不支持 Bayer 去噪')
    decoder.setFbddNoiserd(fbdd)
    decoder.setUseCameraWb(1)
    decoder.setOutputColor(1)
    decoder.setOutputBps(16)
    decoder.setNoAutoBright(1)
    decoder.setBright(1)
    decoder.setHighlight(recover ? 2 : 0)
    decoder.setGamma(0, 1)
    decoder.setGamma(1, 1)
    decoder.unpack()
    decoder.dcrawProcess()
    const { width, height, colors, bits, data } = decoder.dcrawMakeMemImage()
    if (colors !== 3 || bits !== 16 || !ArrayBuffer.isView(data) ||
        data.byteLength !== width * height * 6 || width * height * 6 > maxLinearBytes)
      throw Error('RAW 输出像素格式不支持')
    const buffer = new Uint8Array(data.buffer, data.byteOffset, data.byteLength).slice().buffer
    parentPort.postMessage({
      camera, width, height, channels: 3, stride: width * 6, format: 'rgb16', byteOrder: 'le',
      colorSpace: 'linear-srgb', orientation: 1, transfer: 'linear', blackLevel: 0, whiteLevel: 65535,
      variant: { decoder: 'libraw-wasm', version: LibRaw.version(), fbdd, recover }, data: buffer,
    }, [buffer])
  } finally {
    decoder.dispose()
  }
}

decode(workerData).catch(() => parentPort.postMessage({ error: true }))
