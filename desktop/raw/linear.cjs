'use strict'

const { maxLinearBytes } = require('./linear-limit.mjs')

const { stat } = require('node:fs/promises')
const { extname, join } = require('node:path')
const { Worker } = require('node:worker_threads')
const { checkFbdd } = require('./camera.cjs')
const { rawExtensions } = require('../raw.cjs')

const workerEntry = join(
  __dirname.replace(/([\\/])app\.asar(?=[\\/])/, '$1app.asar.unpacked'),
  'decode.cjs',
)

// Only used in builds without a catalogue linear provider. Never bypass a
// provider's authorization, revision check, cancellation or decode failure.
let ready = Promise.resolve()
async function portable(catalog, id, { fbdd, recover, signal }) {
  signal?.throwIfAborted()
  const file = catalog.original(id)
  if (!rawExtensions.includes(extname(file).slice(1).toLowerCase())) throw Error('需要本地 RAW 文件路径')
  const before = await stat(file)
  if (!before.isFile() || !before.size || before.size > 512 * 1024 * 1024) throw Error('照片过大或不可读')
  signal?.throwIfAborted()
  const frame = await new Promise((resolve, reject) => {
    const worker = new Worker(workerEntry, { workerData: { file, fbdd, recover, linear: true, backend: 'wasm' } })
    const abort = () => { void worker.terminate() }
    signal?.addEventListener('abort', abort, { once: true })
    let message, error
    worker.on('message', (result) => { if (!result.local) message = result.frame })
    worker.once('error', (reason) => { error = reason })
    worker.once('exit', code => {
      signal?.removeEventListener('abort', abort)
      if (signal?.aborted) reject(signal.reason)
      else if (code || !message?.data) reject(error || Error('RAW 解码器意外退出'))
      else resolve(message)
    })
  })
  const after = await stat(file)
  if (catalog.original(id) !== file ||
    ['dev', 'ino', 'ctimeMs', 'mtimeMs', 'size'].some(key => before[key] !== after[key]))
    throw Error('原片在导入期间发生了变化，请重新导入')
  signal?.throwIfAborted()
  return frame
}

async function readPrecisionRaw(catalog, id, { fbdd = 0, recover = false, signal } = {}) {
  signal?.throwIfAborted()
  checkFbdd(fbdd)
  if (typeof recover !== 'boolean') throw TypeError('高光设置无效')
  if (catalog.readRawLinear) return catalog.readRawLinear(id, { fbdd, recover, signal })
  const job = ready.then(() => portable(catalog, id, { fbdd, recover, signal }))
  ready = job.then(() => undefined, () => undefined)
  return job
}

// Passing a large ArrayBuffer directly to Response copies the complete frame.
// A pulled stream keeps a single backing store until Electron has drained it.
function frameResponse({ data, ...metadata }, revision) {
  const { width, height } = metadata
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 ||
    width > 65535 || height > 65535 || width * height * 6 > maxLinearBytes ||
    !(data instanceof ArrayBuffer) || data.byteLength !== width * height * 6)
    throw Error('RAW 线性数据与请求不符')
  let offset = 0
  const body = new ReadableStream({
    pull(controller) {
      const length = Math.min(data.byteLength - offset, 1024 * 1024)
      controller.enqueue(new Uint8Array(data, offset, length))
      offset += length
      if (offset === data.byteLength) controller.close()
    },
  })
  return new Response(body, {
    headers: {
      'Content-Type': 'application/octet-stream',
      'Content-Length': String(data.byteLength),
      'Cache-Control': 'no-store',
      'X-ImageStride-Frame': JSON.stringify(metadata),
      ...(revision && { 'X-ImageStride-Revision': revision }),
    },
  })
}

// Revalidate a resident frame without decoding it or revealing the source path.
async function linearRevision(catalog, id) {
  const file = catalog.original(id)
  const info = await stat(file, { bigint: true })
  if (!info.isFile() || file !== catalog.original(id)) throw Error('原片不可读')
  return require('node:crypto').createHash('sha256')
    .update(JSON.stringify([file, info.dev, info.ino, info.ctimeNs, info.mtimeNs, info.size].map(String)))
    .digest('hex')
}
module.exports = { readPrecisionRaw, frameResponse, linearRevision }
