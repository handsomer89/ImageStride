'use strict'

const { join, extname } = require('node:path')
const { Worker } = require('node:worker_threads')
const { checkFbdd } = require('./raw/camera.cjs')

// File chooser hints only. LibRaw determines support from the actual stream.
const rawExtensions = [
  '3fr',
  'arq',
  'arw',
  'cr2',
  'cr3',
  'crw',
  'dcr',
  'dng',
  'erf',
  'fff',
  'iiq',
  'k25',
  'kdc',
  'mef',
  'mos',
  'mrw',
  'nef',
  'nrw',
  'orf',
  'pef',
  'raf',
  'raw',
  'rw2',
  'rwl',
  'sr2',
  'srf',
  'srw',
  'x3f',
]

// Avoid resolving the worker's ESM and WebAssembly files via the ASAR virtual FS.
const workerEntry = join(
  __dirname.replace(/([\\/])app\.asar(?=[\\/])/, '$1app.asar.unpacked'),
  'raw',
  'decode.cjs',
)

function run(file, fbdd, recover, { thumbnail, linear, signal }) {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted()
    const worker = new Worker(workerEntry, { workerData: { file, fbdd, recover, thumbnail, linear } })
    // Do not advance the serial queue until the previous WASM heap exits.
    const abort = () => { void worker.terminate() }
    signal?.addEventListener('abort', abort, { once: true })
    let result
    worker.once('message', (message) => {
      result = message
    })
    worker.once('error', reject)
    worker.once('exit', (code) => {
      signal?.removeEventListener('abort', abort)
      if (signal?.aborted) return reject(signal.reason)
      if (code === 0 && (linear ? result?.linear : result?.png || (thumbnail && result?.fallback))) resolve(result)
      else reject(new Error(result?.error || 'RAW 解码器意外退出'))
    })
  })
}

// A full sensor, demosaic buffers and a PNG can together take hundreds of MB.
// Retire the worker and its WASM heap before starting another full decode.
// Low-memory mode shares this queue even for the small indexing pass.
let ready = Promise.resolve()
let thumbnails = Promise.resolve()
function schedule(file, fbdd, recover, options = {}) {
  const separate = options.thumbnail && !options.compact
  const job = (separate ? thumbnails : ready).then(() => run(file, fbdd, recover, options))
  const next = job.then(() => undefined, () => undefined)
  if (separate) thumbnails = next
  else ready = next
  return job
}
async function decodeRaw(file, fbdd = 0, onCamera, recover = false) {
  checkFbdd(fbdd)
  if (typeof recover !== 'boolean') throw new TypeError('高光设置无效')
  if (typeof file !== 'string' || !file) throw new TypeError('需要本地 RAW 文件路径')
  const result = await schedule(file, fbdd, recover)
  if (result.camera) onCamera?.(result.camera)
  return Buffer.from(result.png)
}

async function indexRaw(file, compact = false) {
  const result = await schedule(file, 0, false, { thumbnail: true, compact })
  if (!result.fallback) return result
}

async function decodeLinear(file, fbdd = 0, recover = false, signal) {
  checkFbdd(fbdd)
  if (typeof recover !== 'boolean' || typeof file !== 'string' ||
    !rawExtensions.includes(extname(file).slice(1).toLowerCase()))
    throw TypeError('需要本地 RAW 文件路径')
  const { linear } = await schedule(file, fbdd, recover, { linear: true, signal })
  return linear
}

module.exports = { decodeRaw, decodeLinear, indexRaw, rawExtensions }
