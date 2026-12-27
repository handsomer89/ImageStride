'use strict'

const os = require('node:os')
const GiB = 1024 ** 3
const readMemory = () => ({ total: os.totalmem(), free: os.freemem() })
const clamp = (n, fallback, min, max) =>
  Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : fallback

function enoughMemory({ total, free }) {
  return total >= 22 * GiB && free >= Math.max(5 * GiB, total * 0.2)
}

// The main process supplies an upper bound. Never promote a low-memory
// configuration just because there happens to be free VRAM at this instant.
function policy(request, compact, memory) {
  if (!['cpu', 'gpu'].includes(request?.mode) || !enoughMemory(memory)) return
  const mode = request.mode === 'gpu' && !compact && memory.total >= 28 * GiB ? 'gpu' : 'cpu'
  return {
    mode,
    idleMs: clamp(request.idleMs, 120000, 1000, 600000),
    reserveMiB: clamp(request.reserveMiB, 1536, 1280, 8192),
  }
}

function identity({ runtime, weights, plan, folder, script }, cache) {
  return JSON.stringify([
    runtime.root,
    runtime.python,
    runtime.version,
    runtime.device,
    runtime.edition,
    runtime.seal,
    script,
    folder,
    weights.diffusion,
    weights.textEncoder,
    weights.vae,
    plan.variant,
    plan.compact,
    cache.mode,
    cache.reserveMiB,
  ])
}

// A single-owner pool, never a queue. A second process cannot start before
// the previous one has closed its pipes and released its device context.
function workerPool({ open, notify, memory = readMemory }) {
  let session, key, active, variant, expiresAt, idleTimer, monitor, probe
  let mode = 'off',
    closed = false
  let draining = Promise.resolve()

  const snapshot = () => ({
    busy: !!active,
    resident: mode !== 'off',
    mode,
    variant: active?.variant ?? variant,
    expiresAt,
  })
  function publish() {
    try {
      if (!closed) notify?.(snapshot())
    } catch {} // A detached window must not prolong the lifetime of a worker.
  }
  function disarm() {
    clearTimeout(idleTimer)
    clearInterval(monitor)
    idleTimer = monitor = expiresAt = undefined
  }
  function forget(owned) {
    if (owned !== session) return
    disarm()
    session = key = variant = undefined
    mode = 'off'
    publish()
  }
  function retire() {
    const owned = session
    if (owned) {
      draining = owned.stop()
      forget(owned)
    }
    return draining
  }
  function watch(owned) {
    owned.closed.then(() => forget(owned))
  }
  async function pressure(owned) {
    try {
      if (!enoughMemory(memory())) return await retire()
      if (mode !== 'gpu') return
      // The device query and any offload run in Python, never in Electron.
      const reply = await owned.request()
      if (owned !== session) return
      if (reply.mode === 'off') return await retire()
      if (reply.mode === 'cpu') {
        mode = 'cpu'
        publish()
      }
    } catch {
      if (owned === session) await retire()
    }
  }
  function arm(idleMs) {
    expiresAt = Date.now() + idleMs
    idleTimer = setTimeout(retire, idleMs)
    monitor = setInterval(() => {
      if (session && !active && !probe)
        probe = pressure(session).finally(() => {
          probe = undefined
        })
    }, 2500)
    idleTimer.unref?.()
    monitor.unref?.()
  }

  async function run(input) {
    if (closed) throw Error('本地引擎已关闭')
    if (active) throw Error('请等待当前生成结束')
    input.signal.throwIfAborted()
    const controller = new AbortController()
    const signal = AbortSignal.any([input.signal, controller.signal])
    const done = Promise.withResolvers()
    active = { controller, variant: input.plan.variant, done: done.promise }
    disarm()
    signal.addEventListener('abort', retire, { once: true })
    publish()
    try {
      await probe
      await draining
      signal.throwIfAborted()
      const shared = input.runtime.device === 'cpu' || input.runtime.integrated === true
      const cache = shared ? undefined : policy(input.cache, input.plan.compact, memory())
      const nextKey = cache && identity(input, cache)
      if (session && (session.dead || !cache || nextKey !== key)) await retire()
      signal.throwIfAborted()
      if (!session) {
        session = await open({ ...input, signal })
        watch(session)
        key = nextKey
      }
      signal.throwIfAborted()
      const reply = await session.request({ ...input, signal }, cache)
      signal.throwIfAborted()
      if (!session || session.dead || !cache || reply.mode === 'off' || !enoughMemory(memory())) {
        await retire()
        reply.result.retained = { encoder: false, diffusion: false, vae: false }
      } else {
        mode = cache.mode === 'gpu' ? reply.mode : 'cpu'
        variant = input.plan.variant
        arm(cache.idleMs)
      }
      signal.throwIfAborted()
      return reply.result
    } catch (error) {
      await retire()
      if (signal.aborted) throw Error('本次生成已取消')
      throw error
    } finally {
      signal.removeEventListener('abort', retire)
      active = undefined
      done.resolve()
      publish()
    }
  }
  async function release() {
    const job = active
    job?.controller.abort()
    await retire()
    await job?.done
    return snapshot()
  }
  function close() {
    closed = true
    return release()
  }
  return { run, snapshot, release, close }
}

module.exports = { workerPool }
