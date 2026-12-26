'use strict'

const { join } = require('node:path')
const { Worker } = require('node:worker_threads')
const { checkFbdd } = require('./raw/camera.cjs')

// File chooser hints only. LibRaw determines support from the actual stream.
const rawExtensions = [
  '3fr',
  'arw',
  'cr2',
  'cr3',
  'crw',
  'dcr',
  'dng',
  'erf',
  'fff',
  'iiq',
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

function run(file, fbdd, recover) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(workerEntry, { workerData: { file, fbdd, recover } })
    let result
    worker.once('message', (message) => {
      result = message
    })
    worker.once('error', reject)
    worker.once('exit', (code) => {
      if (code === 0 && result?.png) resolve(result)
      else reject(new Error(result?.error || 'RAW 解码器意外退出'))
    })
  })
}

// A full sensor, demosaic buffers and a PNG can together take hundreds of MB.
// Retire each worker (including its WASM heap) before starting another decode.
let ready = Promise.resolve()
async function decodeRaw(file, fbdd = 0, onCamera, recover = false) {
  checkFbdd(fbdd)
  if (typeof recover !== 'boolean') throw new TypeError('高光设置无效')
  if (typeof file !== 'string' || !file) throw new TypeError('需要本地 RAW 文件路径')
  const job = ready.then(() => run(file, fbdd, recover))
  ready = job.then(
    () => undefined,
    () => undefined,
  )
  const result = await job
  if (result.camera) onCamera?.(result.camera)
  return Buffer.from(result.png)
}

module.exports = { decodeRaw, rawExtensions }
