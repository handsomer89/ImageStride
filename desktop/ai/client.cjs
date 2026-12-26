const { join } = require('node:path')
const { denoisePlan, validRect, validSize } = require('./denoise/grid.mjs')
const ids = new Map([
  ['faces', 'yunet'],
  ['matte', 'matte'],
  ['blemish', 'abpn'],
  ['tone', 'smooth'],
  ['detail', 'detail'],
  ['identity', 'sface'],
  ['depth', 'depth'],
  ['denoise', 'denoise'],
])

const alternatives = new Map([
  ['denoise', 'drunet'],
  ['depth', 'depth-full'],
  ['detail', 'quick'],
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
  const { task, rgba, width, height, rect, variant, strength, denoiseWindow } = input
  if (task !== 'denoise') return rect === undefined && denoiseWindow === undefined
  if (!validSize(width, height) || !Number.isInteger(strength) || strength < 0 || strength > 100) return false
  if (denoiseWindow === undefined) return rect === undefined || validRect(width, height, rect)
  // The backing buffer of a subarray could contain the whole photograph.
  // Check the minimal reflected tile extent against the host memory profile.
  if (!(rgba.buffer instanceof ArrayBuffer) || rgba.byteOffset || rgba.buffer.byteLength !== rgba.byteLength)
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
  const limit = task === 'denoise' ? 12000 : task === 'detail' ? 5120 : task === 'faces' ? 1600 : 1280
  return (
    ids.has(task) &&
    (input.requestId === undefined ||
      (typeof input.requestId === 'string' && /^[0-9a-f-]{36}$/i.test(input.requestId))) &&
    (variant === undefined || variant === ids.get(task) || variant === alternatives.get(task)) &&
    typeof gpu === 'boolean' &&
    [width, height].every((n) => Number.isInteger(n) && n > 0 && n <= limit) &&
    (rgba instanceof Uint8ClampedArray || rgba instanceof Uint8Array) &&
    rgba.byteLength === width * height * 4 &&
    (strengthMap === undefined || (task === 'detail' && validMap(strengthMap))) &&
    (task !== 'detail' ||
      (width * height <= 8388608 && Number.isInteger(strength) && strength >= 0 && strength <= 100)) &&
    validDenoise(input, compact) &&
    (task !== 'identity' || (width === 112 && height === 112)) &&
    (task !== 'depth' || [width, height].every((n) => n >= 56 && n <= 518 && n % 14 === 0)) &&
    (task !== 'tone' || (width === 512 && height === 512)) &&
    (task !== 'matte' || (width % 32 === 0 && height % 32 === 0))
  )
}

function createInference({ utilityProcess, store, compact, progress }) {
  let child,
    pending,
    timer,
    closed = false,
    queue = Promise.resolve(),
    queued = 0
  let last
  const jobs = new Map()
  // An aborted crop preview may be waiting behind a different preview,
  // analysis or export. Only terminate the child running this exact request.
  function cancel(requestId) {
    if (requestId === undefined) {
      if (pending && !pending.job.requestId) stop()
      return
    }
    const job = jobs.get(requestId)
    if (!job) return
    job.cancelled = true
    if (pending?.job === job) stop()
  }
  function stop() {
    clearTimeout(timer)
    const c = child
    child = undefined
    c?.kill()
    pending?.reject(Error('本地推理已停止'))
    pending = undefined
  }
  function spawn() {
    const proc = utilityProcess.fork(join(__dirname, 'worker.cjs'), [], {
      serviceName: 'ImageStride · 本地推理',
      env: { ...process.env, ORT_DISABLE_TELEMETRY: '1' },
    })
    proc.on('message', (msg) => {
      if (child !== proc || !pending) return
      if (msg.progress) {
        timer?.refresh()
        progress?.({ ...msg.progress, requestId: pending.job.requestId })
        return
      }
      if (msg.error) pending.reject(Error(msg.error))
      else pending.resolve(msg)
      pending = undefined
    })
    proc.once('exit', () => {
      if (child !== proc) return
      child = undefined
      pending?.reject(Error('推理进程意外退出'))
      pending = undefined
    })
    return proc
  }
  async function execute(input, job) {
    if (closed) throw Error('应用正在关闭')
    if (job.cancelled) throw Error('已取消')
    clearTimeout(timer)
    const id = input.variant ?? ids.get(input.task)
    const location = await store.path(id)
    if (closed) throw Error('应用正在关闭')
    if (job.cancelled) throw Error('已取消')
    try {
      // Never forward arbitrary renderer properties to the process that loads native graphs.
      const { task, width, height, rgba, gpu, strength, strengthMap: map } = input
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
      const result = await new Promise((resolve, reject) => {
        const proc = (child ??= spawn())
        pending = { resolve, reject, job }
        timer = setTimeout(() => {
          reject(Error('推理超时'))
          stop()
        }, 180000)
        proc.postMessage({
          task,
          width,
          height,
          rgba,
          gpu,
          strength,
          strengthMap,
          rect,
          denoiseWindow,
          location,
          id,
          compact,
        })
      })
      last = { task, backend: result.backend, ms: result.ms, fallback: result.fallback }
      return result
    } finally {
      clearTimeout(timer)
      pending = undefined
      timer = setTimeout(stop, compact ? 20000 : 60000)
      timer.unref()
    }
  }
  function infer(input) {
    if (!validRequest(input, compact)) throw Error('无效的本地推理请求')
    if (queued >= 6) throw Error('请稍后重试，当前有多项任务')
    const job = { requestId: input.requestId, cancelled: false }
    if (job.requestId) {
      if (jobs.has(job.requestId)) throw Error('重复的推理任务')
      jobs.set(job.requestId, job)
    }
    queued++
    const task = queue
      .then(() => execute(input, job))
      .finally(() => {
        if (job.requestId) jobs.delete(job.requestId)
        queued--
      })
    queue = task.catch(() => {})
    return task
  }
  return {
    infer,
    cancel,
    last: () => last,
    stop,
    close() {
      closed = true
      stop()
    },
  }
}
module.exports = { createInference, validRequest }
