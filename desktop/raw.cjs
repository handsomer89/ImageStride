'use strict'

const { join } = require('node:path')
const { Worker } = require('node:worker_threads')
const { expectedRawVariant } = require('./raw/native.cjs')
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

function cancelled() {
  return new DOMException('RAW decode cancelled', 'AbortError')
}

function run(request, signal) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(workerEntry, { workerData: request })
    let result, error, local = false
    function cancel() {
      if (local) void worker.terminate()
      else worker.postMessage('cancel')
    }
    signal.addEventListener('abort', cancel, { once: true })
    worker.on('message', (message) => {
      if (message.local) {
        // No child remains. WASM and synchronous PNG work can be terminated.
        local = true
        if (signal?.aborted) cancel()
      } else result = message
    })
    worker.once('error', (err) => { error = err })
    worker.once('exit', (code) => {
      signal.removeEventListener('abort', cancel)
      if (signal?.aborted) return reject(cancelled())
      if (code === 0 && (request.linear ? result?.frame : result?.png || (request.thumbnail && result?.fallback)))
        resolve(result)
      else reject(error || new Error(result?.error || 'RAW 解码器意外退出'))
    })
  })
}

// A full sensor, demosaic buffers and the result can take hundreds of MB.
// Retire both the helper and worker before starting another full decode.
const shutdown = new AbortController()
let ready = Promise.resolve()
let thumbnails = Promise.resolve()
function schedule(request, signal, compact = false) {
  const { file, fbdd, recover, thumbnail } = request
  checkFbdd(fbdd)
  if (typeof recover !== 'boolean') throw new TypeError('高光设置无效')
  if (typeof file !== 'string' || !file) throw new TypeError('需要本地 RAW 文件路径')
  if (signal?.aborted || shutdown.signal.aborted) throw cancelled()
  const separate = thumbnail && !compact
  const previous = separate ? thumbnails : ready
  let cancel
  const queued = signal && new Promise((_, reject) => {
    cancel = () => reject(cancelled())
    signal.addEventListener('abort', cancel, { once: true })
  })
  const job = previous.then(() => {
    signal?.removeEventListener('abort', cancel)
    if (signal?.aborted || shutdown.signal.aborted) throw cancelled()
    return run(request, signal ? AbortSignal.any([signal, shutdown.signal]) : shutdown.signal)
  })
  // Never advance the queue on an early cancellation of a waiting caller.
  const next = job.then(() => undefined, () => undefined)
  if (separate) thumbnails = next
  else ready = next
  return queued ? Promise.race([job, queued]) : job
}

async function decodeRaw(file, fbdd = 0, onCamera, recover = false, { signal, onVariant } = {}) {
  const result = await schedule({ file, fbdd, recover }, signal)
  onVariant?.(result.variant)
  if (result.camera) onCamera?.(result.camera)
  return Buffer.from(result.png)
}

async function decodeRawLinear(file, { fbdd = 0, recover = false, signal } = {}) {
  const result = await schedule({ file, fbdd, recover, linear: true }, signal)
  return result.frame
}

async function indexRaw(file, compact = false, { signal } = {}) {
  const result = await schedule({ file, fbdd: 0, recover: false, thumbnail: true }, signal, compact)
  if (!result.fallback) return result
}

// Reap helpers before Electron exits or the portable updater moves the app.
function close() {
  shutdown.abort()
  return Promise.all([ready, thumbnails])
}

module.exports = { linearCamera: true, expectedRawVariant, decodeRaw, decodeRawLinear, indexRaw, rawExtensions, close }
