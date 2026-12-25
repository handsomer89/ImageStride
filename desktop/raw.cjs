'use strict'

const { join } = require('node:path')
const { Worker } = require('node:worker_threads')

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

function run(file) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(workerEntry, { workerData: file })
    let result
    worker.once('message', (message) => {
      result = message
    })
    worker.once('error', reject)
    worker.once('exit', (code) => {
      if (code === 0 && result?.png) resolve(Buffer.from(result.png))
      else reject(new Error(result?.error || 'RAW 解码器意外退出'))
    })
  })
}

// A full sensor, demosaic buffers and a PNG can together take hundreds of MB.
// Retire each worker (including its WASM heap) before starting another decode.
let ready = Promise.resolve()
async function decodeRaw(file) {
  if (typeof file !== 'string' || !file) throw new TypeError('需要本地 RAW 文件路径')
  const job = ready.then(() => run(file))
  ready = job.then(
    () => undefined,
    () => undefined,
  )
  return job
}

module.exports = { decodeRaw, rawExtensions }
