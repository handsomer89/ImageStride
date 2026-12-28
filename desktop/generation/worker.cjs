'use strict'
const { spawn } = require('node:child_process')
const { join } = require('node:path')
const { mkdtemp, rmdir, mkdir, readdir } = require('node:fs/promises')
const { workerPool } = require('./worker-pool.cjs')
const { isolatedEnv } = require('./portable-install.cjs')
const diagnostics = require('../diagnostics/events.cjs')

const messages = {
  device: '推理引擎与所选设备不匹配。请在生成模型设置中检查设备和引擎版本。',
  nvidia: 'NVIDIA CUDA 不可用。请检查显卡驱动和 NVIDIA 版引擎，或选用 CPU。',
  mps: 'Apple MPS 不可用，请改用 CPU。',
  amd: 'AMD ROCm 不可用。请检查显卡与 Windows ROCm 的兼容性、驱动和 AMD 版引擎，或选用 CPU。',
  intel: 'Intel XPU 不可用。请检查显卡是否支持 XPU、更新驱动并安装 Intel 版引擎，或选用 CPU。',
  dependencies: '本地引擎缺少千问 2.1 节点或运行依赖。请在生成模型设置中重新安装对应版本的引擎。',
  int4: '当前设备或引擎无法执行 ConvRot W4A4。请换用 Turbo INT8 或其他推理设备。',
  int8: '当前设备或引擎无法执行 ConvRot INT8。请检查引擎版本或选择其他推理设备。',
  operator: '所选设备不支持本次推理所需的算子。请检查驱动和引擎版本，或更换推理设备。',
  ram: '当前可用内存不足以分段加载千问模型。请关闭占用内存的程序，或改用独立显卡。',
  memory: '内存或显存不足，请降低生成尺寸，开启节省显存并关闭占用显卡的程序后重试。',
  engine: '本地推理遇到错误。请检查引擎版本、模型和设备驱动。',
}
const stages = new Set([
  'runtime',
  'autoencoder',
  'encoder',
  'conditioning',
  'diffusion',
  'sampling',
  'decoding',
])
const cacheModes = new Set(['off', 'cpu', 'gpu'])
const packageSetting = /^(?:PYTHON|HF_|HUGGINGFACE|COMFY_|TORCH_|IMAGESTRIDE_|HSA_OVERRIDE_GFX_VERSION)/i
const gpuSetting =
  /^(?:(?:CUDA|HIP|ROCR)_VISIBLE_DEVICES|ONEAPI_DEVICE_SELECTOR|SYCL_DEVICE_FILTER|ZE_AFFINITY_MASK)$/i
const cancelled = () => Error('本次生成已取消')
function engineCode(code) {
  if (['nvidia', 'amd', 'intel', 'mps', 'device'].includes(code)) return 'ERR_DEVICE'
  if (['ram', 'memory'].includes(code)) return 'ERR_MEMORY'
  if (['int4', 'int8', 'operator'].includes(code)) return 'ERR_OPERATOR'
  return code === 'dependencies' ? 'ERR_DEPENDENCIES' : 'ERR_RUNTIME'
}
const components = (state) => ({
  encoder: state?.encoder === true,
  diffusion: state?.diffusion === true,
  vae: state?.vae === true,
})

async function cleanup(work) {
  // Only remove the empty directories owned by this worker.
  for (const entry of await readdir(work, { withFileTypes: true }).catch(() => [])) {
    if (entry.isDirectory() && /^(?:input|torchinductor_.+)$/.test(entry.name))
      await rmdir(join(work, entry.name)).catch(() => {})
  }
  await rmdir(work).catch(() => {})
}

async function openSession({ runtime, script, folder, signal, debug }, launch = spawn) {
  signal.throwIfAborted()
  const { device } = runtime
  if (!['nvidia', 'amd', 'intel', 'cpu', 'mps'].includes(device)) throw Error(messages.device)
  await mkdir(folder, { recursive: true })
  const work = await mkdtemp(join(folder, 'session-'))
  try {
    signal.throwIfAborted()
    const env = runtime.isolated ? isolatedEnv(work) : { ...process.env }
    for (const key of Object.keys(env))
      if (packageSetting.test(key) || gpuSetting.test(key)) delete env[key]
    if (debug) env.IMAGESTRIDE_WORKER_DEBUG = '1'
    env.TEMP = env.TMP = work
    const child = launch(runtime.python, ['-B', '-I', ...(runtime.isolated ? ['-S'] : []), '-u', script, runtime.root], {
      cwd: work,
      env,
      windowsHide: true,
      shell: false,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    return channel(child, work, device, runtime.integrated === true)
  } catch (error) {
    if (!signal.aborted) diagnostics.record('generation.failed', { code: 'ERR_PROCESS_START' })
    await cleanup(work)
    throw error
  }
}

// One outstanding request per pipe. Only the current request owns a result
// buffer, callbacks and abort listener. The idle session retains none of them.
function channel(proc, work, device, integrated) {
  const exited = Promise.withResolvers()
  let current,
    closingDebug,
    stopping = false,
    completed = false
  function finish(error) {
    const job = current
    if (!job) return
    current = undefined
    clearTimeout(job.timer)
    job.signal?.removeEventListener('abort', job.cancel)
    if (error) return job.reject(error)
    if (job.checkRuntime) return job.resolve(job.capabilities)
    const { pixels, width, height, elapsed, peakMiB, device, mode } = job
    const reused = completed && job.resident && job.reused?.process === true
    const result = pixels && {
      rgba: new Uint8Array(pixels.buffer, pixels.byteOffset, pixels.byteLength),
      width,
      height,
      elapsed,
      peakMiB,
      device,
      reused: { process: reused, ...components(reused && job.reused) },
      retained: components(mode !== 'off' && job.retained),
    }
    if (pixels) completed = true
    job.resolve({ result, mode })
  }

  function stop(reason = cancelled(), code) {
    if (!stopping) {
      stopping = true
      // Pressure probes, deliberate release and user cancellation aren't failures.
      if (code === 'ERR_PROCESS_START' && !current)
        diagnostics.record('generation.failed', { code })
      else if (code && current && !current.probe && !current.signal?.aborted)
        diagnostics.record('generation.failed', { code, compact: current.compact })
      // The error event travels on stdout, while the diagnostic is a
      // separate pipe. Retain only its opt-in sink until both have drained.
      closingDebug = current?.debug
      finish(reason)
      // Closing the pipe also kills an orphaned Windows venv interpreter.
      proc.stdin.destroy()
      proc.kill()
    }
    return exited.promise
  }
  function armTimeout(job) {
    clearTimeout(job.timer)
    const delay = job.probe ? 10000 : job.checkRuntime ? 120000 : 30 * 60 * 1000
    const message = job.probe || job.checkRuntime ? '引擎状态检查超时' : '本次推理已超过 30 分钟没有进展，已停止'
    job.timer = setTimeout(() => stop(Error(message), 'TimeoutError'), delay)
  }
  proc.once('error', () => stop(Error('无法启动本地推理进程，请检查所选环境。'), 'ERR_PROCESS_START'))
  proc.once('close', (code) => {
    // stop() already handled both explicit kills and protocol failures.
    if (!stopping && code !== 0 && !current?.signal?.aborted && !current?.probe) {
      diagnostics.record('generation.crash', {
        code: 'ERR_CHILD_PROCESS_EXITED',
        ...(Number.isInteger(code) ? { exitCode: code } : {}),
        ...(current ? { compact: current.compact } : {}),
      })
    }
    stopping = true
    closingDebug = undefined
    const job = current
    if (job) {
      if (job.signal?.aborted) finish(cancelled())
      else if (code === 0 && job.checkRuntime && job.capabilities && !job.text.length) finish()
      else if (code === 0 && !job.resident && job.pixels && job.offset === job.pixels.length) finish()
      else {
        if (code === 0 && !job.probe)
          diagnostics.record('generation.failed', { code: 'ERR_INVALID_DATA', compact: job.compact })
        finish(Error('推理进程提前退出，请检查可用内存、显存和引擎安装。'))
      }
    }
    cleanup(work).then(exited.resolve, exited.resolve)
  })
  proc.stderr.setEncoding('utf8')
  proc.stderr.on('data', (text) => (current?.debug ?? closingDebug)?.(text))
  proc.stdin.on('error', () => stop(Error('本地引擎连接已关闭，请重试。'), 'EPIPE'))
  proc.stdout.on('error', () => stop(Error('读取生成图失败，请重试。'), 'EIO'))
  proc.stdout.on('data', (bytes) => {
    if (stopping) return
    const job = current
    if (!job) return void stop()
    let code = 'ERR_INVALID_DATA'
    try {
      let data = bytes
      while (data.length > 0) {
        if (job.pixels) {
          if (job.offset + data.length > job.pixels.length) throw Error('本机生成的图像长度异常')
          job.offset += data.copy(job.pixels, job.offset)
          // One-shot processes must exit cleanly as well. Persistent ones
          // acknowledge a result only after releasing per-image state.
          if (job.resident && job.offset === job.pixels.length) finish()
          return
        }
        const eol = data.indexOf(10)
        const size = eol === -1 ? data.length : eol
        if (job.text.length + size > 4096) throw Error('无法解析本地引擎进度')
        job.text = Buffer.concat([job.text, data.subarray(0, size)])
        if (eol === -1) return
        const msg = JSON.parse(job.text.toString('utf8'))
        data = data.subarray(eol + 1)
        job.text = Buffer.alloc(0)
        if (msg?.stage === 'error') {
          code = engineCode(msg.code)
          throw Error(
            (Object.hasOwn(messages, msg.code) ? messages[msg.code] : messages.engine) +
              '（' +
              job.stage +
              '）',
          )
        }
        if (job.checkRuntime) {
          if (
            msg?.stage !== 'capabilities' ||
            job.capabilities ||
            data.length ||
            typeof msg.int8 !== 'boolean' ||
            typeof msg.int4 !== 'boolean'
          )
            throw Error('无法读取引擎检测结果')
          job.capabilities = {
            available: msg.int8 || msg.int4,
            int8: msg.int8,
            int4: msg.int4,
            integrated: msg.integrated === true,
            deviceName: typeof msg.device === 'string' ? msg.device.slice(0, 140) : undefined,
            reason: Object.hasOwn(messages, msg.code) ? messages[msg.code] : undefined,
          }
          return
        }
        if (job.probe) {
          if (msg?.stage !== 'cache' || !cacheModes.has(msg.mode) || data.length)
            throw Error('本地引擎状态异常')
          job.mode = msg.mode
          return finish()
        }
        if (msg?.stage === 'result') {
          const expected = job.width * job.height * 4
          if (msg.bytes !== expected || msg.width !== job.width || msg.height !== job.height)
            throw Error('生成的图像尺寸与请求不符')
          job.pixels = Buffer.allocUnsafe(expected)
          job.elapsed = msg.elapsed
          job.peakMiB = msg.peakMiB
          job.mode = job.resident && cacheModes.has(msg.cache) ? msg.cache : 'off'
          job.reused = msg.reused
          job.retained = msg.retained
          continue
        }
        if (!stages.has(msg?.stage)) throw Error('无法识别的引擎响应')
        // CPU and emulated kernels can take much longer overall. Each
        // reported stage or sample step still has a bounded stall timeout.
        armTimeout(job)
        if (typeof msg.device === 'string') job.device = msg.device.slice(0, 140)
        job.stage = msg.stage
        job.progress?.({
          stage: job.stage,
          device: job.device,
          step: msg.step,
          steps: msg.steps,
          elapsed: msg.elapsed,
        })
      }
    } catch (e) {
      stop(e instanceof SyntaxError ? Error('本机引擎返回了无法识别的数据') : e, code)
    }
  })

  function request(input, cache, checkRuntime = false) {
    if (stopping) return Promise.reject(Error('本地引擎已退出，请重试。'))
    if (current) return Promise.reject(Error('本地引擎正在工作'))
    const probe = !input
    const { signal, progress, debug, frames, weights, plan } = input ?? {}
    const job = {
      ...Promise.withResolvers(),
      probe,
      checkRuntime,
      signal,
      progress,
      debug,
      width: plan?.width,
      height: plan?.height,
      compact: plan?.compact === true,
      resident: !!cache,
      stage: 'runtime',
      text: Buffer.alloc(0),
      offset: 0,
      cancel: () => stop(cancelled()),
    }
    current = job
    armTimeout(job)
    signal?.addEventListener('abort', job.cancel, { once: true })
    try {
      if (signal?.aborted) job.cancel()
      else if (probe) proc.stdin.write('{"control":"pressure"}\n')
      else if (checkRuntime)
        proc.stdin.write(JSON.stringify({ control: 'capabilities', device, integrated }) + '\n')
      else {
        // The main process resolves the device. A workflow can never supply it.
        const images = frames.map((f) => [f.width, f.height])
        const header = { ...plan, device, integrated, weights, images, cache }
        proc.stdin.write(JSON.stringify(header) + '\n')
        for (const frame of frames) proc.stdin.write(frame.rgba)
      }
    } catch {
      stop(Error('无法向本地引擎传递数据，请重试。'), 'EPIPE')
    }
    return job.promise
  }
  return {
    request,
    stop,
    closed: exited.promise,
    get dead() {
      return stopping
    },
  }
}

// Explicit install/recheck only. No model paths, prompts or image bytes are
// sent to the interpreter, and the temporary process is never pooled.
async function probeRuntime(options, launch = spawn) {
  let session
  try {
    session = await openSession(options, launch)
    return await session.request(options, undefined, true)
  } catch (error) {
    options.signal.throwIfAborted()
    const reason = error.code ? '无法启动本地引擎检测，请检查安装目录。' : error.message
    return { available: false, int8: false, int4: false, reason }
  } finally {
    await session?.stop()
  }
}

// The original call remains single-use even if a caller adds a cache property.
async function runWorker(input) {
  const session = await openSession(input)
  try {
    return (await session.request(input)).result
  } finally {
    await session.stop()
  }
}

function createWorkerPool({ notify, memory, launch } = {}) {
  return workerPool({ notify, memory, open: (options) => openSession(options, launch) })
}

module.exports = { runWorker, createWorkerPool, probeRuntime }
