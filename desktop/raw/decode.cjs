'use strict'

const { parentPort, workerData } = require('node:worker_threads')
const { readFile, stat } = require('node:fs/promises')
const { pathToFileURL } = require('node:url')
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

async function decode({ file: path, fbdd = 0, recover = false, thumbnail, linear }) {
  checkFbdd(fbdd)
  const info = await stat(path)
  if (!info.isFile() || !info.size || (linear && info.size > 512 * 1024 * 1024)) throw new Error('RAW 文件为空或不可用')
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
    if (recover) reserveHeadroom(decoder)
    else if (linear) {
      decoder.setOutputBps(16)
      decoder.setGamma(0, 1)
      decoder.setGamma(1, 1)
    }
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
    if (linear) return { linear: require('./linear.cjs').linearFrame(bitmap, fbdd, recover) }
    if (thumbnail) {
      if (bitmap.width * 2 !== width || bitmap.height * 2 !== height) return { fallback: true }
      const small = makeThumbnail(bitmap)
      return small ? { png: small, width, height, camera } : { fallback: true }
    }
    return { png: png(recover ? rollHighlights(bitmap) : bitmap), camera }
  } finally {
    decoder.dispose()
  }
}

decode(workerData).then(
  (frame) => parentPort.postMessage(frame, frame.linear ? [frame.linear.data] : frame.png ? [frame.png] : []),
  (err) =>
    parentPort.postMessage({
      error:
        err.name === 'LibRawError' ? 'RAW 文件损坏或不支持该相机或压缩方式 (' + err.code + ')' : err.message,
    }),
)
