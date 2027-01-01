'use strict'

const { parentPort, workerData } = require('node:worker_threads')
const { readFile, stat } = require('node:fs/promises')
const { pathToFileURL } = require('node:url')
const { pngVariant } = require('./variant.cjs')
const { nativeBitmap, linearFrame } = require('./native.cjs')
const { cameraSummary, checkFbdd } = require('./camera.cjs')
const { reserveHeadroom, rollHighlights } = require('./highlights.cjs')
const { crc32, deflateSync, constants } = require('node:zlib')

function chunk(type, data) {
  const head = Buffer.alloc(8)
  head.writeUInt32BE(data.length)
  head.write(type, 4, 'ascii')
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(data, crc32(head.subarray(4))))
  return [head, data, crc]
}

// LibRaw's packed bitmap has no stride or alpha channel. A PNG Sub filter keeps
// the intermediate lossless and avoids pulling a native codec into Electron.
function png({ width, height, colors, bits, data }) {
  if (![1, 3].includes(colors) || bits !== 8 || width * height * colors !== data.length)
    throw new Error('RAW 输出像素格式不支持')
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header[8] = bits
  header[9] = colors === 3 ? 2 : 0
  const row = width * colors
  const filtered = Buffer.allocUnsafe((row + 1) * height)
  for (let i = 0, j = 0; i < data.length; ) {
    filtered[j++] = 1
    for (let c = 0; c < colors; c++) filtered[j++] = data[i++]
    for (let x = colors; x < row; x++, i++) filtered[j++] = data[i] - data[i - colors]
  }
  // Noisy sensor residuals have few long repeated strings. Avoid a costly
  // dictionary search on large frames. This changes compression, never pixels.
  const body = deflateSync(filtered, {
    level: 2,
    strategy: data.length >= 8 * 1024 * 1024 ? constants.Z_RLE : constants.Z_DEFAULT_STRATEGY,
  })
  const chunks = [
    Buffer.from('89504e470d0a1a0a', 'hex'),
    ...chunk('IHDR', header),
    ...chunk('sRGB', Buffer.from([0])),
    ...chunk('IDAT', body),
    ...chunk('IEND', Buffer.alloc(0)),
  ]
  // Allocate an independent backing store so transferring even small results
  // does not attempt to detach a pooled Node Buffer.
  const result = Buffer.alloc(chunks.reduce((n, item) => n + item.length, 0))
  let offset = 0
  for (const item of chunks) offset += item.copy(result, offset)
  return result.buffer
}

// Half-size development is only needed if there is no usable camera JPEG.
// The memory writer has already applied the orientation in this case.
function developedPreview({ width, height, colors, bits, data }, camera) {
  if (colors !== 3 || bits !== 8 || data.length !== width * height * 3) return { fallback: true }
  const pixels = { raw: { width, height, channels: colors } }
  return { preview: data, pixels, width: width * 2, height: height * 2, camera }
}

async function wasmDecode({ file: path, fbdd, recover, thumbnail, backend, linear }, info, embedded = false) {
  // The decoder build uses a wasm32 heap with a 2 GiB maximum.
  const heap = 2 ** 31
  if (info.size >= heap) throw new Error('RAW 文件超出解码器可用内存')
  const { LibRaw } = await import(pathToFileURL(require.resolve('@colorhythm/libraw-wasm')).href)
  await LibRaw.initialize()
  const decoder = new LibRaw()
  await decoder.waitUntilReady()
  try {
    const input = await readFile(path)
    decoder.open(
      input.byteLength === input.buffer.byteLength
        ? input.buffer
        : input.buffer.slice(input.byteOffset, input.byteOffset + input.byteLength),
    )
    const samples = decoder.getRawWidth() * decoder.getRawHeight()
    if (samples * (recover || linear ? 14 : 8) + input.length >= heap) throw new Error('RAW 像素尺寸超出解码器可用内存')
    const camera = cameraSummary(decoder)
    let width, height
    if (thumbnail) {
      width = decoder.getActiveWidth()
      height = decoder.getActiveHeight()
      const flip = decoder.getFlip()
      if (flip & 4) [width, height] = [height, width]
      if (!width || !height || width % 2 || height % 2 || decoder.getPixelAspect() !== 1 ||
          samples > 160_000_000 || (!camera?.bayer && decoder.getFilters() !== 9)) return { fallback: true }
      if (embedded) {
        try {
          decoder.unpackThumb()
          const image = decoder.dcrawMakeMemThumb()
          if (image.type_ === 'LIBRAW_IMAGE_JPEG' && image.data_size <= 32 * 1024 ** 2)
            return { preview: image.data, flip, width, height, camera, reusable: true }
        } catch { /* No embedded preview. Check half-size eligibility below. */ }
      }
      if (!camera?.bayer || samples > 64_000_000) return { fallback: true }
      if (embedded) return // Let the native decoder develop this thumbnail.
    }
    if (fbdd) {
      if (camera?.bayer === false) throw Error('此 RAW 格式不支持 Bayer 去噪')
      decoder.setFbddNoiserd(fbdd)
    }
    decoder.setHalfSize(thumbnail ? 1 : 0)
    decoder.setUseCameraWb(1)
    decoder.setOutputColor(1)
    if (linear) {
      // Match native scene-linear scaling, including recovery. The PNG
      // path reserves an extra stop and cannot supply this frame.
      decoder.setOutputBps(16)
      decoder.setNoAutoBright(1)
      decoder.setBright(1)
      decoder.setHighlight(recover ? 2 : 0)
      decoder.setGamma(0, 1)
      decoder.setGamma(1, 1)
    } else if (recover) reserveHeadroom(decoder)
    else {
      decoder.setOutputBps(8)
      decoder.setGamma(0, 1 / 2.4)
      decoder.setGamma(1, 12.92)
    }
    decoder.unpack()
    decoder.dcrawProcess()
    // The memory writer already applies the orientation from the camera.
    // Reading its final dimensions avoids rotating portrait photographs twice.
    const bitmap = decoder.dcrawMakeMemImage()
    if (linear) {
      const { width, height, colors, bits, data } = bitmap
      const { maxLinearBytes } = require('./linear-limit.mjs')
      if (colors !== 3 || bits !== 16 || !ArrayBuffer.isView(data) ||
        data.byteLength !== width * height * 6 || data.byteLength > maxLinearBytes)
        throw Error('RAW 输出像素格式不支持')
      const packed = new Uint8Array(data.buffer, data.byteOffset, data.byteLength).slice()
      const frame = linearFrame({ width, height, stride: width * 6, version: LibRaw.version(), data: packed },
        { fbdd, recover }, 'libraw-wasm')
      return { frame: { ...frame, camera } }
    }
    if (thumbnail) {
      if (bitmap.width * 2 !== width || bitmap.height * 2 !== height) return { fallback: true }
      return developedPreview(bitmap, camera)
    }
    return {
      png: png(recover ? rollHighlights(bitmap) : bitmap), camera,
      variant: pngVariant('libraw-wasm', LibRaw.version(), fbdd, recover, backend !== 'wasm'),
    }
  } finally {
    decoder.dispose()
  }
}

async function decode(request) {
  const { file, fbdd, thumbnail, linear, recover, backend } = request
  checkFbdd(fbdd)
  const info = await stat(file)
  if (!info.isFile() || !info.size) throw Error('RAW 文件为空或不可用')
  if (info.size > 512 * 1024 * 1024) throw Error('RAW 文件超出解码器可用内存')

  // Read the camera's ready-made preview before starting a demosaic. A
  // missing preview (or a camera unknown to WASM) can still develop normally.
  if (request.embedded) {
    const result = await wasmDecode(request, info, true).catch(() => undefined)
    if (result) return result
  }

  // Only the test harness asks the worker to force a particular backend.
  // During native decoding the child must be reaped before the worker exits.
  let nativeCrash
  if (backend !== 'wasm') {
    const controller = new AbortController()
    const cancel = () => controller.abort()
    parentPort.once('message', cancel)
    let bitmap
    try {
      bitmap = await nativeBitmap(request, controller.signal)
    } catch (error) {
      if (controller.signal.aborted || backend === 'native')
        throw Object.assign(Error('RAW 解码器意外退出'), { native: true, code: error.code, exitCode: error.exitCode })
      if (error.code === 'ERR_CHILD_PROCESS_EXITED') nativeCrash = { exitCode: error.exitCode }
    } finally {
      parentPort.off('message', cancel)
    }
    if (bitmap?.fallback) return bitmap
    if (bitmap) {
      if (linear) return { frame: { ...linearFrame(bitmap, request), camera: bitmap.camera } }
      parentPort.postMessage({ local: true })
      const { camera } = bitmap
      if (thumbnail) return developedPreview(bitmap, camera)
      return {
        png: png(recover ? rollHighlights(bitmap) : bitmap), camera,
        variant: pngVariant('libraw-native', bitmap.version, fbdd, recover),
      }
    }
  }
  parentPort.postMessage({ local: true, wasm: true, nativeCrash })
  return wasmDecode(request, info)
}

function start(request) {
  decode(request).then(result => {
    if (result.reusable) parentPort.once('message', next => { if (next !== 'cancel') start(next) })
    const buffer = result.frame?.data ?? result.preview?.buffer ?? result.png
    parentPort.postMessage(result, buffer ? [buffer] : [])
  }, err => parentPort.postMessage({
    native: err.native === true,
    code: err.name === 'LibRawError' ? 'LibRawError' : err.code,
    exitCode: err.exitCode,
    error: err.name === 'LibRawError' ? 'RAW 文件损坏或不支持该相机或压缩方式 (' + err.code + ')' : err.message,
  }))
}
start(workerData)
