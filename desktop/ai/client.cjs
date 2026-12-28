const { join } = require('node:path')
const { denoisePlan, validRect, validSize, validRgb16Window } = require('./denoise/grid.mjs')
const { validObjectRequest } = require('./sam/request.cjs')
const { createSelector } = require('./selection.cjs')
const diagnostics = require('../diagnostics/events.cjs')
const ids = new Map([
  ['faces', 'yunet'],
  ['matte', 'matte'],
  ['blemish', 'abpn'],
  ['tone', 'smooth'],
  ['detail', 'detail'],
  ['identity', 'sface'],
  ['depth', 'depth'],
  ['denoise', 'denoise'],
  ['object', 'sam-decoder'],
])

const alternatives = new Map([
  ['denoise', ['drunet']],
  ['depth', ['depth-full']],
  ['detail', ['quick']],
  ['matte', ['biref', 'biref-lite']],
])
function validMap(map) {
  if (!map) return false
  const { width, height, data, area } = map
  if (
    ![width, height].every((n) => Number.isInteger(n) && n > 0 && n <= 512) ||
    !(data instanceof Uint8Array) ||
    data.length !== width * height ||
    data.some((x) => x > 100)
  )
    return false
  return (
    area === undefined ||
    (!!area &&
      [area.x, area.y, area.w, area.h].every(Number.isFinite) &&
      area.x >= 0 &&
      area.y >= 0 &&
      area.w > 0 &&
      area.h > 0 &&
      area.x + area.w <= 1.000001 &&
      area.y + area.h <= 1.000001)
  )
}
function validDenoise(input, compact) {
  const { task, width, height, rect, variant, strength, denoiseWindow } = input
  const pixels = input.rgb16 ?? input.rgba
  if (task !== 'denoise') return rect === undefined && denoiseWindow === undefined
  if (!validSize(width, height) || !Number.isInteger(strength) || strength < 0 || strength > 100) return false
  if (denoiseWindow === undefined) return rect === undefined || validRect(width, height, rect)
  // The backing buffer of a subarray could contain the whole photograph.
  // Check the minimal reflected tile extent against the host memory profile.
  if (!(pixels.buffer instanceof ArrayBuffer) || pixels.byteOffset || pixels.buffer.byteLength !== pixels.byteLength)
    return false
  try {
    denoisePlan({ width, height, rect, model: variant ?? 'denoise', compact, denoiseWindow })
    return true
  } catch {
    return false
  }
}
function validRequest(input, compact = false) {
  if (!input || typeof input !== 'object') return false
  const { task, rgba, width, height, gpu, strength, strengthMap, variant } = input
  if (
    input.requestId !== undefined &&
    (typeof input.requestId !== 'string' || !/^[0-9a-f-]{36}$/i.test(input.requestId))
  )
    return false
  const { rgb16, transfer } = input
  if (rgb16 !== undefined) {
    // RGB16 is restricted to the existing verified denoise window geometry.
    // Refuse whole-frame messages, ambiguous encodings and hidden bytes.
    if (task !== 'denoise' || !validRgb16Window(input)) return false
  } else if (transfer !== undefined) return false
  if (task === 'object') return validObjectRequest(input)
  const biref = task === 'matte' && (variant === 'biref' || variant === 'biref-lite')
  const limit = task === 'denoise' ? 12000 : task === 'detail' ? 5120 : biref ? 2048 : task === 'faces' ? 1600 : 1280
  return (
    ids.has(task) &&
    input.points === undefined &&
    (variant === undefined || variant === ids.get(task) || !!alternatives.get(task)?.includes(variant)) &&
    typeof gpu === 'boolean' &&
    [width, height].every((n) => Number.isInteger(n) && n > 0 && n <= limit) &&
    (rgb16 !== undefined || ((rgba instanceof Uint8ClampedArray || rgba instanceof Uint8Array) &&
      rgba.byteLength === width * height * 4)) &&
    (strengthMap === undefined || (task === 'detail' && validMap(strengthMap))) &&
    (task !== 'detail' ||
      (width * height <= 8388608 && Number.isInteger(strength) && strength >= 0 && strength <= 100)) &&
    validDenoise(input, compact) &&
    (task !== 'identity' || (width === 112 && height === 112)) &&
    (task !== 'depth' || [width, height].every((n) => n >= 56 && n <= 518 && n % 14 === 0)) &&
    (task !== 'tone' || (width === 512 && height === 512)) &&
    (task !== 'matte' || biref || (width % 32 === 0 && height % 32 === 0))
  )
}

function payload(input, id, location, compact, encoderLocation) {
  // Never forward arbitrary renderer properties to the process that loads native graphs.
  const { task, width, height, rgba, gpu, strength, strengthMap: map } = input
  if (task === 'object')
    return { task, width, height, rgba, gpu, points: input.points, id, encoderLocation, location, compact }
  const region = input.rect
  const rect = region && { x: region.x, y: region.y, w: region.w, h: region.h }
  const source = input.denoiseWindow
  const denoiseWindow = source && {
    fullWidth: source.fullWidth,
    fullHeight: source.fullHeight,
    x: source.x,
    y: source.y,
    ...(id === 'drunet' ? { noiseBin: source.noiseBin } : {}),
  }
  const area = map?.area
  const strengthMap = map && {
    width: map.width,
    height: map.height,
    data: map.data,
    area: area && { x: area.x, y: area.y, w: area.w, h: area.h },
  }
  const pixels = input.rgb16 ? { rgb16: input.rgb16, transfer: input.transfer } : { rgba }
  return { task, width, height, ...pixels, gpu, strength, strengthMap, rect, denoiseWindow, location, id, compact }
}

function createInference({ utilityProcess, store, compact, progress, devices, adapters, cudaDirectory, profile, version }) {
  let child, active, deadline, idle, last, draining
  let closed = false
  const selector = profile && createSelector({ profile, version, compact })
  // Keep actual waiting jobs, not chained callbacks that retain a cancelled
  // preview's pixel buffer until every preceding export is complete.
  const waiting = []

  function retire() {
    clearTimeout(idle)
    const proc = child
    child = undefined
    if (!proc) return
    // fork() returns before Electron has a PID. A cancelled preview can
    // already be posted at that point, and kill() would just return false.
    // Keep the exit fence until the actual child has stopped, including a
    // child that only finishes spawning after the caller has timed out.
    const gate = draining = Promise.withResolvers()
    let retry, retries = 0
    const terminate = () => {
      if (draining !== gate) return
      try {
        if (proc.kill() !== false) return
      } catch {}
      // A failed native stop on an already running child is also retryable.
      // Never signal by numeric PID, as it can be reused by another process.
      if (draining === gate && proc.pid && retries++ < 2)
        retry = setTimeout(terminate, 100 * retries)
    }
    const timer = setTimeout(() => {
      gate.expired = true
      gate.resolve(false)
      for (const job of waiting.splice(0)) {
        job.input = undefined
        diagnostics.record('inference.failed', { ...context(job), code: 'TimeoutError' })
        job.reject(Error('推理超时'))
      }
    }, 2500)
    proc.once('exit', () => {
      clearTimeout(timer)
      clearTimeout(retry)
      proc.removeListener('spawn', terminate)
      if (draining === gate) draining = undefined
      gate.resolve(true)
      advance()
    })
    if ('pid' in proc && proc.pid === undefined) proc.once('spawn', terminate)
    else terminate()
  }
  function releaseIdle() {
    if (!child || active || waiting.length) return false
    retire()
    return true
  }
  function context(job) {
    return {
      task: job.task, model: job.model, compact: compact === true,
      ...(job.linear !== undefined ? { linear: job.linear } : {}),
    }
  }
  function finish(job, error, result, failureCode) {
    if (active !== job) return
    clearTimeout(deadline)
    job.input = undefined
    // Model/provider probes can outlive a cancelled request. Drop their
    // references to the backing stores even if a probe is still awaiting I/O.
    if (job.preparing) {
      delete job.preparing.rgba
      delete job.preparing.rgb16
      delete job.preparing.strengthMap
      job.preparing = undefined
    }
    active = undefined
    // Keep this timeout running while the next model's path is checked.
    // A failed or cancelled lookup must never leave a worker resident forever.
    if (job.posted && child && !closed) {
      idle = setTimeout(retire, job.task === 'object' ? (compact ? 12000 : 30000) : compact ? 20000 : 60000)
      idle.unref()
    }
    if (error) {
      // Stops, cancellations and app shutdown have no failure code.
      if (failureCode) diagnostics.record('inference.failed', { ...context(job), code: failureCode })
      job.reject(error)
    } else {
      if (job.plan) {
        try {
          result.selection = job.plan.record(result)
        } catch {
          result.selection = 'default'
        }
        delete result.failed
        delete result.sampleMs
      } else if (job.selection) result.selection = job.selection
      // A high-precision export streams many windows. Record one origin sample
      // and transitions to CPU fallback, never every window or progress tick.
      if (job.linear === undefined || job.origin || (result.fallback && !last?.fallback)) {
        diagnostics.record('inference.done', {
          ...context(job),
          ...(['CPU', 'DirectML', 'CUDA', 'CoreML'].includes(result.backend) ? { backend: result.backend } : {}),
          ...(Number.isFinite(result.ms) ? { ms: result.ms } : {}),
          fallback: result.fallback === true,
        })
      }
      last = { task: job.task, backend: result.backend, ms: result.ms, fallback: result.fallback }
      job.resolve(result)
    }
    advance()
  }
  function stop() {
    retire()
    if (active) finish(active, Error('本地推理已停止'))
  }
  function cancel(requestId) {
    if (requestId === undefined) return
    if (active && active.requestId === requestId) {
      if (active.posted) stop()
      else finish(active, Error('已取消'))
      return
    }
    const index = waiting.findIndex((job) => job.requestId === requestId)
    if (index < 0) return
    const [job] = waiting.splice(index, 1)
    job.input = undefined
    job.reject(Error('已取消'))
  }
  function spawn() {
    const proc = utilityProcess.fork(join(__dirname, 'worker.cjs'), [], {
      serviceName: 'ImageStride · 本地推理',
      env: { ...process.env, ORT_DISABLE_TELEMETRY: '1' },
    })
    proc.on('message', (msg) => {
      if (child !== proc || !active?.posted) return
      if (msg.progress) {
        deadline.refresh()
        progress?.({ ...msg.progress, requestId: active.requestId })
        return
      }
      if (msg.error) finish(active, Error(msg.error), undefined, 'ERR_INFERENCE')
      else finish(active, null, msg)
    })
    proc.once('exit', (exitCode) => {
      if (child !== proc) return
      clearTimeout(idle)
      child = undefined
      // retire() detaches the child before intentional kills, including timeouts.
      if (active?.posted || exitCode !== 0) {
        diagnostics.record('inference.crash', {
          ...(active?.posted ? context(active) : {}),
          code: 'ERR_CHILD_PROCESS_EXITED',
          ...(Number.isInteger(exitCode) ? { exitCode } : {}),
        })
      }
      if (active?.posted) finish(active, Error('推理进程意外退出'))
    })
    return proc
  }
  async function post(job) {
    const id = job.task === 'object' ? ids.get(job.task) : (job.input.variant ?? ids.get(job.task))
    job.model = id
    if (job.input.rgb16) {
      job.linear = job.input.transfer === 'linear'
      job.origin = job.input.rect.x === 0 && job.input.rect.y === 0
    }
    // Both components are resolved by the application store. No path or
    // model variant from an object-selection request reaches this worker.
    const encoderLocation = job.task === 'object' ? await store.path('sam-encoder') : undefined
    if (job !== active) return
    const location = await store.path(id)
    if (job !== active) return
    const message = job.preparing = payload(job.input, id, location, compact, encoderLocation)
    if (job.preferred === 'cpu') message.gpu = false
    job.selection = message.gpu ? 'default' : 'manual'
    if (message.gpu && devices) {
      // Resolve an opaque saved preference against the host's verified providers.
      // Never pass an adapter index supplied directly by the renderer.
      message.deviceIds = await devices(job.preferred)
      if (job !== active) return
      if (job.preferred && job.preferred !== 'auto' && adapters) {
        const list = await adapters()
        if (job !== active) return
        if (list?.some((card) => card.key === job.preferred)) {
          job.selection = 'manual'
          message.retry = true
        }
      }
    }
    if (job.sampling && selector && (message.deviceIds?.length || job.preferred === 'cpu')) {
      let timer
      try {
        // A busy or unavailable profile must never hold up an inference.
        const cards = message.gpu ? await adapters() : []
        if (job !== active) return
        const loaded = await Promise.race([
          selector.load().then(() => true),
          new Promise((resolve) => { timer = setTimeout(resolve, 25, false) }),
        ])
        if (job !== active) return
        if (loaded) {
          job.plan = selector.plan(message, cards, job.preferred, waiting.length > 0)
          if (job.plan) Object.assign(message, job.plan.options)
        }
      } catch {
        // Advisory only. Keep the trusted device order and CPU fallback.
      } finally {
        clearTimeout(timer)
      }
      if (job !== active) return
    }
    if (message.deviceIds?.some((id) => typeof id === 'string' && id.startsWith('cuda-')))
      message.cudaDirectory = cudaDirectory
    job.input = undefined
    clearTimeout(idle)
    // Idle eviction may have happened while verifying the model.
    if (draining && !await draining.promise) throw Error('推理超时')
    if (job !== active) return
    const proc = (child ??= spawn())
    job.posted = true
    deadline.refresh()
    job.preparing = undefined
    proc.postMessage(message)
  }
  function advance() {
    if (active || draining || closed || !waiting.length) return
    const job = (active = waiting.shift())
    deadline = setTimeout(() => {
      if (active !== job) return
      if (job.posted) retire()
      finish(job, Error('推理超时'), undefined, 'TimeoutError')
    }, 180000)
    post(job).catch((error) => {
      if (active !== job) return
      if (job.posted) retire()
      const code = ['ENOENT', 'EACCES', 'ENOMEM', 'EIO', 'EPIPE'].includes(error?.code)
        ? error.code
        : 'ERR_INFERENCE'
      finish(job, error, undefined, code)
    })
  }
  function infer(input, preferred, sampling = true) {
    if (!validRequest(input, compact)) throw Error('无效的本地推理请求')
    if (preferred !== undefined && (typeof preferred !== 'string' || preferred.length > 64))
      throw Error('无效的显卡选择')
    if (closed) return Promise.reject(Error('应用正在关闭'))
    if (draining?.expired) throw Error('推理超时')
    // Count backing stores rather than views. Keep one 64 MP RGBA job
    // possible on compact systems, but never six full-size frames.
    const bytes = (input.rgba ?? input.rgb16).buffer.byteLength + (input.strengthMap?.data.buffer.byteLength ?? 0)
    const total = waiting.reduce((n, job) => n + job.bytes, (active?.bytes ?? 0) + bytes)
    if (total > (compact ? 288 : 512) * 1024 * 1024 || waiting.length + Number(!!active) >= 6) throw Error('请稍后重试，当前有多项任务')
    const { task, requestId } = input
    if (requestId && (active?.requestId === requestId || waiting.some((job) => job.requestId === requestId)))
      throw Error('重复的推理任务')
    if (task === 'object') {
      // Snapshot just the whitelisted click state while it waits in the queue.
      const { width, height, rgba, gpu } = input
      const points = input.points.map(({ x, y, positive }) => ({ x, y, positive }))
      input = { task, width, height, rgba, gpu, points }
    } else {
      // Drop unrecognized properties before queueing, including nested
      // renderer data that are not part of the inference protocol.
      const variant = input.variant
      input = { ...payload(input, variant ?? ids.get(task), undefined, compact), variant }
    }
    const { promise, resolve, reject } = Promise.withResolvers()
    waiting.push({ task, requestId, bytes, input, preferred, sampling: sampling === true, resolve, reject })
    advance()
    return promise
  }
  return {
    infer,
    cancel,
    last: () => last,
    stop,
    releaseIdle,
    get busy() { return !!(active || waiting.length || draining) },
    async releaseBeforeGeneration() {
      releaseIdle()
      if (draining && !await draining.promise) throw Error('推理超时')
    },
    close() {
      closed = true
      for (const job of waiting.splice(0)) {
        job.input = undefined
        job.reject(Error('应用正在关闭'))
      }
      stop()
      return Promise.allSettled([selector?.flush(), draining?.promise])
    },
  }
}
module.exports = { createInference, validRequest }
