'use strict'

const { extname, join } = require('node:path')
const { existsSync } = require('node:fs')
const { Worker } = require('node:worker_threads')
const { expectedRawVariant } = require('./raw/native.cjs')
const { checkFbdd } = require('./raw/camera.cjs')
const { nativeVersion, wasmVersion } = require('./raw/variant.cjs')
const { rawExtensions } = require('./raw/extensions.cjs')
// The standalone decoder fixture contains only raw.cjs and the raw/ directory.
const diagnostics = existsSync(join(__dirname, 'diagnostics', 'events.cjs'))
  ? require('./diagnostics/events.cjs')
  : undefined

// Avoid resolving the worker's ESM and WebAssembly files via the ASAR virtual FS.
const workerEntry = join(
  __dirname.replace(/([\\/])app\.asar(?=[\\/])/, '$1app.asar.unpacked'),
  'raw',
  'decode.cjs',
)

function cancelled() {
  return new DOMException('RAW decode cancelled', 'AbortError')
}

function report(request, event, backend, fields) {
  // Indexing a folder can create hundreds of thumbnail jobs. Only report an
  // actual decoder crash from that path, not ordinary skips or small previews.
  if (!diagnostics || (request.thumbnail && event !== 'raw.crash')) return
  const extension = extname(request.file).slice(1).toLowerCase()
  diagnostics.record(event, {
    ...(rawExtensions.includes(extension) ? { format: extension } : {}),
    fbdd: request.fbdd,
    recover: request.recover,
    linear: request.linear === true,
    ...(backend ? { backend, version: backend === 'libraw-native' ? nativeVersion : wasmVersion } : {}),
    ...fields,
  })
}

// One idle reader across a burst of camera JPEGs. It owns no photos, child
// process or open handles. Drop its WASM heap as soon as the burst ends.
let takeReader
function parkReader(worker) {
  if (takeReader || shutdown.signal.aborted) return void worker.terminate()
  const drop = () => {
    clearTimeout(timer)
    takeReader = undefined
    worker.off('exit', drop).off('error', drop)
    return worker
  }
  const timer = setTimeout(() => drop().terminate(), 1000)
  timer.unref()
  worker.once('exit', drop).once('error', drop).unref()
  takeReader = drop
}

function run(request, signal) {
  return new Promise((resolve, reject) => {
    const started = performance.now()
    let worker, result, error, backend, local = false
    try {
      if (request.embedded) worker = takeReader?.()
      if (worker) {
        worker.ref()
        worker.postMessage(request)
      } else worker = new Worker(workerEntry, { workerData: request })
    } catch (cause) {
      report(request, 'raw.failed', undefined, { code: 'ERR_PROCESS_START' })
      return reject(cause)
    }
    function cancel() {
      if (local) void worker.terminate()
      else worker.postMessage('cancel')
    }
    signal.addEventListener('abort', cancel, { once: true })
    worker.on('message', receive).once('error', failed).once('exit', finish)
    function failed(err) { error = err }
    function receive(message) {
      if (message.local) {
        // No child remains. WASM and synchronous PNG work can be terminated.
        local = true
        backend = message.wasm ? 'libraw-wasm' : 'libraw-native'
        if (message.nativeCrash && !signal.aborted) {
          // A native crash and a successful WASM recovery are distinct events.
          const { exitCode } = message.nativeCrash
          report(request, 'raw.crash', 'libraw-native', {
            code: 'ERR_CHILD_PROCESS_EXITED',
            ...(Number.isInteger(exitCode) ? { exitCode } : {}),
          })
        }
        if (signal?.aborted) cancel()
      } else {
        result = message
        if (message.reusable) {
          if (signal.aborted) return void worker.terminate()
          worker.off('message', receive).off('error', failed).off('exit', finish)
          parkReader(worker)
          finish(0)
        }
      }
    }
    function finish(code) {
      signal.removeEventListener('abort', cancel)
      if (signal?.aborted) return reject(cancelled())
      const ms = Math.round(performance.now() - started)
      if (result?.native) backend = 'libraw-native'
      else if (result?.frame) backend = result.frame.variant?.decoder ?? backend
      const valid = request.linear ? result?.frame : result?.png || (request.thumbnail && (result?.preview || result?.fallback))
      if (code === 0 && valid) {
        report(request, 'raw.done', backend, {
          ms, fallback: result.variant?.fallback === true || (request.linear === true && backend === 'libraw-wasm'),
        })
        return resolve(result)
      }
      if (code !== 0 || error) {
        const reason = error?.code === 'ERR_WORKER_OUT_OF_MEMORY' ? error.code : 'ERR_WORKER_UNCAUGHT_EXCEPTION'
        report(request, 'raw.crash', backend, { ms, code: reason, exitCode: code })
      } else {
        const reason = diagnostics?.errorCode({ code: result?.code ?? 'ERR_INVALID_DATA' })
        report(request, reason === 'ERR_CHILD_PROCESS_EXITED' ? 'raw.crash' : 'raw.failed', backend, {
          ms, code: reason,
          ...(Number.isInteger(result?.exitCode) ? { exitCode: result.exitCode } : {}),
        })
      }
      reject(error || new Error(result?.error || 'RAW 解码器意外退出'))
    }
  })
}

// Keep the resize inside the same job as the decoder. A corrupt or cropped
// JPEG may still have a usable sensor, so retry only that case at half size.
async function index(request, signal) {
  const { thumbnail } = require('./raw/thumbnail.cjs')
  for (const embedded of [true, false]) {
    const image = await run({ ...request, embedded }, signal)
    if (!image.preview) return
    const result = await thumbnail(image.preview, image).catch(() => undefined)
    signal.throwIfAborted()
    if (result || image.pixels) return result
  }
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
    const stop = signal ? AbortSignal.any([signal, shutdown.signal]) : shutdown.signal
    return thumbnail ? index(request, stop) : run(request, stop)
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
  return schedule({ file, fbdd: 0, recover: false, thumbnail: true }, signal, compact)
}

// Reap helpers before Electron exits or the portable updater moves the app.
function close() {
  shutdown.abort()
  return Promise.all([ready, thumbnails, takeReader?.().terminate()])
}

module.exports = { expectedRawVariant, decodeRaw, decodeRawLinear, indexRaw, rawExtensions, close }
