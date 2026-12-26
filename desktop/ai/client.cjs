const { join } = require('node:path')
const ids = new Map([
  ['faces', 'yunet'],
  ['matte', 'matte'],
  ['blemish', 'abpn'],
  ['tone', 'smooth'],
  ['detail', 'detail'],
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
function validRequest({ task, rgba, width, height, gpu, strength, strengthMap } = {}) {
  const limit = task === 'detail' ? 5120 : task === 'faces' ? 1600 : 1280
  return (
    ids.has(task) &&
    typeof gpu === 'boolean' &&
    [width, height].every((n) => Number.isInteger(n) && n > 0 && n <= limit) &&
    (rgba instanceof Uint8ClampedArray || rgba instanceof Uint8Array) &&
    rgba.byteLength === width * height * 4 &&
    (strengthMap === undefined || (task === 'detail' && validMap(strengthMap))) &&
    (task !== 'detail' ||
      (width * height <= 8388608 && Number.isInteger(strength) && strength >= 0 && strength <= 100)) &&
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
        progress?.(msg.progress)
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
  async function execute(input) {
    if (closed) throw Error('应用正在关闭')
    clearTimeout(timer)
    const id = ids.get(input.task)
    const location = await store.path(id)
    if (closed) throw Error('应用正在关闭')
    try {
      // Never forward arbitrary renderer properties to the process that loads native graphs.
      const { task, width, height, rgba, gpu, strength, strengthMap: map } = input
      const area = map?.area
      const strengthMap = map && {
        width: map.width,
        height: map.height,
        data: map.data,
        area: area && { x: area.x, y: area.y, w: area.w, h: area.h },
      }
      const result = await new Promise((resolve, reject) => {
        const proc = (child ??= spawn())
        pending = { resolve, reject }
        timer = setTimeout(() => {
          reject(Error('推理超时'))
          stop()
        }, 180000)
        proc.postMessage({ task, width, height, rgba, gpu, strength, strengthMap, location, id, compact })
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
    if (!validRequest(input)) throw Error('无效的本地推理请求')
    if (queued >= 6) throw Error('请稍后重试，当前有多项任务')
    queued++
    const task = queue.then(() => execute(input))
    queue = task.catch(() => {}).finally(() => queued--)
    return task
  }
  return {
    infer,
    last: () => last,
    stop,
    close() {
      closed = true
      stop()
    },
  }
}
module.exports = { createInference, validRequest }
