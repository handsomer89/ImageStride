'use strict'
const { spawn } = require('node:child_process')
const { join } = require('node:path')
const { mkdtemp, rmdir, mkdir, readdir } = require('node:fs/promises')
const { workerPool } = require('./worker-pool.cjs')

const messages = {
  device: '当前运行环境需要支持 BF16 的 NVIDIA 显卡和 CUDA 版 PyTorch。',
  dependencies: 'ComfyUI 环境缺少千问 2.1 节点或 Python 依赖。请在生成设置中重新选择环境。',
  int4: '当前 ComfyUI 或 comfy-kitchen 缺少 ConvRot W4A4 支持。请更新运行环境或换用 Turbo INT8。',
  memory: '内存或显存不足，请降低生成尺寸，开启节省显存并关闭占用显卡的程序后重试。',
  engine: '本地推理遇到错误。请检查 ComfyUI 版本、模型与显卡驱动。',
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
const cancelled = () => Error('本次生成已取消')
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
  await mkdir(folder, { recursive: true })
  const work = await mkdtemp(join(folder, 'session-'))
  try {
    signal.throwIfAborted()
    const env = { ...process.env }
    for (const key of Object.keys(env))
      if (/^(?:PYTHON|HF_|HUGGINGFACE|COMFY_|TORCH_|IMAGESTRIDE_|CUDA_VISIBLE_DEVICES$)/i.test(key))
        delete env[key]
    if (debug) env.IMAGESTRIDE_WORKER_DEBUG = '1'
    env.TEMP = env.TMP = work
    const child = launch(runtime.python, ['-B', '-I', '-u', script, runtime.root], {
      cwd: work,
      env,
      windowsHide: true,
      shell: false,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    return channel(child, work)
  } catch (error) {
    await cleanup(work)
    throw error
  }
}

// One outstanding request per pipe. Only the current request owns a result
// buffer, callbacks and abort listener. The idle session retains none of them.
function channel(proc, work) {
  const exited = Promise.withResolvers()
  let current,
    stopping = false,
    completed = false
  function finish(error) {
    const job = current
    if (!job) return
    current = undefined
    clearTimeout(job.timer)
    job.signal?.removeEventListener('abort', job.cancel)
    if (error) return job.reject(error)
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

  function stop(reason = cancelled()) {
    if (!stopping) {
      stopping = true
      finish(reason)
      // Closing the pipe also kills an orphaned Windows venv interpreter.
      proc.stdin.destroy()
      proc.kill()
    }
    return exited.promise
  }
  proc.once('error', () => stop(Error('无法启动本地推理进程，请检查所选环境。')))
  proc.once('close', (code) => {
    stopping = true
    const job = current
    if (job) {
      if (job.signal?.aborted) finish(cancelled())
      else if (code === 0 && !job.resident && job.pixels && job.offset === job.pixels.length) finish()
      else finish(Error('推理进程提前退出，请检查显存和运行环境。'))
    }
    cleanup(work).then(exited.resolve, exited.resolve)
  })
  proc.stderr.on('data', (b) => current?.debug?.(b.toString('utf8')))
  proc.stdin.on('error', () => stop(Error('本地引擎连接已关闭，请重试。')))
  proc.stdout.on('error', () => stop(Error('读取生成图失败，请重试。')))
  proc.stdout.on('data', (bytes) => {
    if (stopping) return
    const job = current
    if (!job) return void stop()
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
        if (msg?.stage === 'error')
          throw Error(
            (Object.hasOwn(messages, msg.code) ? messages[msg.code] : messages.engine) +
              '（' +
              job.stage +
              '）',
          )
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
      stop(e instanceof SyntaxError ? Error('本机引擎返回了无法识别的数据') : e)
    }
  })

  function request(input, cache) {
    if (stopping) return Promise.reject(Error('本地引擎已退出，请重试。'))
    if (current) return Promise.reject(Error('本地引擎正在工作'))
    const probe = !input
    const { signal, progress, debug, frames, weights, plan } = input ?? {}
    const job = {
      ...Promise.withResolvers(),
      probe,
      signal,
      progress,
      debug,
      width: plan?.width,
      height: plan?.height,
      resident: !!cache,
      stage: 'runtime',
      text: Buffer.alloc(0),
      offset: 0,
      cancel: () => stop(cancelled()),
      timer: setTimeout(
        () => stop(Error(probe ? '引擎状态检查超时' : '本次推理超过 30 分钟，已停止')),
        probe ? 10000 : 30 * 60 * 1000,
      ),
    }
    current = job
    signal?.addEventListener('abort', job.cancel, { once: true })
    try {
      if (signal?.aborted) job.cancel()
      else if (probe) proc.stdin.write('{"control":"pressure"}\n')
      else {
        const header = { ...plan, weights, images: frames.map((f) => [f.width, f.height]), cache }
        proc.stdin.write(JSON.stringify(header) + '\n')
        for (const frame of frames) proc.stdin.write(frame.rgba)
      }
    } catch {
      stop(Error('无法向本地引擎传递数据，请重试。'))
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

module.exports = { runWorker, createWorkerPool }
