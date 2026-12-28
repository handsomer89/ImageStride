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

// Downsample after LibRaw has applied camera orientation. Only a 340px
// thumbnail crosses IPC. No camera JPEG/EXIF or half-size edit data escapes.
function makeThumbnail({ width, height, colors, bits, data }) {
  const scale = Math.min(1, 340 / Math.max(width, height))
  const w = Math.round(width * scale)
  const h = Math.round(height * scale)
  if (!w || !h || colors !== 3 || bits !== 8 || data.length !== width * height * 3) return
  const out = Buffer.alloc(w * h * 3)
  for (let y = 0, j = 0; y < h; y++) {
    const top = Math.floor(y * height / h)
    const bottom = Math.floor((y + 1) * height / h)
    for (let x = 0; x < w; x++) {
      const left = Math.floor(x * width / w)
      const right = Math.floor((x + 1) * width / w)
      const n = (bottom - top) * (right - left)
      let r = 0,
        g = 0,
        b = 0
      for (let row = top; row < bottom; row++) {
        for (let i = (row * width + left) * 3, end = i + (right - left) * 3; i < end; ) {
          r += data[i++]
          g += data[i++]
          b += data[i++]
        }
      }
      out[j++] = Math.round(r / n)
      out[j++] = Math.round(g / n)
      out[j++] = Math.round(b / n)
    }
  }
  return png({ width: w, height: h, colors, bits, data: out })
}

async function wasmDecode({ file: path, fbdd, recover, thumbnail, backend, linear }, info) {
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
    // For special sensor layouts or odd sizes, do not infer the native
    // dimensions from a scaled decode. The regular importer will use LibRaw's
    // final full-size dimensions instead.
    if (thumbnail) {
      width = decoder.getActiveWidth()
      height = decoder.getActiveHeight()
      if (decoder.getFlip() & 4) [width, height] = [height, width]
      if (!camera?.bayer || decoder.getPixelAspect() !== 1 || width % 2 || height % 2 || samples > 64_000_000)
        return { fallback: true }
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
      const small = makeThumbnail(bitmap)
      return small ? { png: small, width, height, camera } : { fallback: true }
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
      const { camera, width, height } = bitmap
      if (thumbnail) {
        const small = makeThumbnail(bitmap)
        return small ? { png: small, width: width * 2, height: height * 2, camera } : { fallback: true }
      }
      return {
        png: png(recover ? rollHighlights(bitmap) : bitmap), camera,
        variant: pngVariant('libraw-native', bitmap.version, fbdd, recover),
      }
    }
  }
  parentPort.postMessage({ local: true, wasm: true, nativeCrash })
  return wasmDecode(request, info)
}

decode(workerData).then(
  (result) => {
    const buffer = result.frame?.data ?? result.png
    parentPort.postMessage(result, buffer ? [buffer] : [])
  },
  (err) =>
    parentPort.postMessage({
      native: err.native === true,
      code: err.name === 'LibRawError' ? 'LibRawError' : err.code,
      exitCode: err.exitCode,
      error:
        err.name === 'LibRawError' ? 'RAW 文件损坏或不支持该相机或压缩方式 (' + err.code + ')' : err.message,
    }),
)
