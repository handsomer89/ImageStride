// This module runs inside a separate utility process. No downloaded script,
// Python interpreter, pickle loader or arbitrary graph path is exposed to IPC.
process.env.ORT_DISABLE_TELEMETRY = '1'
const ort = require('onnxruntime-node')
const { readFile } = require('node:fs/promises')
const { createHash } = require('node:crypto')
const { definition } = require('../models/manifest.cjs')
const { availableParallelism } = require('node:os')
const { createObjectSelection } = require('./sam/index.cjs')
const { attempts, availableProviders, retryDelay } = require('./providers.cjs')
const { memoryUsage } = require('node:process')
const isolated = new Set(['denoise', 'drunet', 'depth-full', 'depth', 'sam-decoder', 'biref', 'biref-lite'])
const faces = new Set(['yunet', 'sface'])
ort.env.logLevel = 'error'

function tensor(input, width, height, channels = 3) {
  return new ort.Tensor('float32', input, [1, channels, height, width])
}
function rgb(data, n) {
  const floats = new Float32Array(n * 3)
  for (let i = 0; i < n; i++) {
    for (let k = 0; k < 3; k++) floats[k * n + i] = data[4 * i + k] / 127.5 - 1
  }
  return floats
}
async function verified(id, file) {
  const model = definition(id)
  const bytes = await readFile(file)
  if (bytes.length !== model.bytes || createHash('sha256').update(bytes).digest('hex') !== model.sha256)
    throw Error('模型校验失败，请在模型中心修复')
  return bytes
}
function createRuntime() {
  let key
  const sessions = new Map()
  const providers = availableProviders(ort)
  const unavailable = new Map()
  const objects = createObjectSelection(ort)
  function resident() {
    let bytes = memoryUsage.rss()
    for (const session of sessions.values()) bytes += (session.residentMiB ?? 0) * 2 ** 20
    return bytes
  }
  async function clear(keepFaces = false) {
    key = undefined
    objects.clear()
    for (const [name, session] of sessions) {
      if (keepFaces && faces.has(name)) continue
      sessions.delete(name)
      await session.release()
    }
  }
  async function run(input, backend, weights, deviceId, sample) {
    const { id, rgba, width, height, task, compact } = input
    // In a portrait batch, face detection and matching precede the same
    // retouch steps on each frame. Allow only these two sessions to cross
    // between groups, never a change of backend or a large standalone graph.
    const provider = deviceId === undefined ? backend : { name: backend, deviceId }
    const target = deviceId === undefined ? backend : backend + '-' + deviceId
    const repair = target + '-repair'
    const vision = target + '-vision'
    const current =
      compact || isolated.has(id)
        ? target + '-' + id
        : id === 'abpn' || id === 'smooth' || (faces.has(id) && key === repair)
          ? repair
          : vision
    if (key !== current) {
      await clear((key === repair && current === vision) || (key === vision && current === repair))
      key = current
    }
    async function session(name) {
      if (sessions.has(name)) return sessions.get(name)
      sample.cold = true
      if (task === 'object' && compact) {
        // Hold only one SAM graph on low-memory machines. Encoder outputs
        // are CPU tensors, independent of the session's scratch buffers.
        for (const [other, s] of sessions) {
          sessions.delete(other)
          await s.release()
        }
      }
      const checkpoint = await weights(task === 'object' ? name : id)
      let data = checkpoint
      if (id === 'quick') data = require('./detail/quick.cjs').buildQuick(checkpoint)
      if (id === 'smooth') data = require('./abpn/index.cjs').buildSmoothing(checkpoint)
      if (id === 'abpn') {
        const graph = require('./abpn/index.cjs')
        data = name === 'detector' ? graph.buildDetector(checkpoint) : graph.buildRepair(checkpoint)
      }
      const options = {
        executionProviders: [provider],
        executionMode: 'sequential',
        graphOptimizationLevel: 'all',
        enableMemPattern: false,
        enableCpuMemArena: !compact,
        intraOpNumThreads: Math.min(compact ? 4 : 8, availableParallelism()),
        interOpNumThreads: 1,
        logSeverityLevel: 3,
      }
      const s = backend === 'cuda'
        ? await require('./cuda/session.cjs').cudaSession(input.cudaDirectory, deviceId,
          options.intraOpNumThreads, data, compact)
        : await ort.InferenceSession.create(data, options)
      sessions.set(name, s)
      return s
    }
    switch (task) {
      case 'object':
        return objects.select(input, session)
      case 'denoise':
        return require('./denoise/index.cjs').denoise({
          rgba,
          rgb16: input.rgb16,
          transfer: input.transfer,
          width,
          height,
          model: id,
          session: await session(id),
          strength: input.strength,
          tensor,
          compact,
          onProgress: input.onProgress,
          signal: input.signal,
          rect: input.rect,
          denoiseWindow: input.denoiseWindow,
        })
      case 'identity':
        return require('./matching/index.cjs').identify({
          rgba,
          width,
          height,
          session: await session('sface'),
          tensor,
        })
      case 'depth':
        return require('./depth.cjs').estimate({ rgba, width, height, session: await session(id), tensor })
      case 'faces': {
        const before = performance.now()
        const s = await session('yunet')
        const creation = performance.now() - before
        if (input.measure) sample.scans = []
        const { detectFaces } = require('./yunet.cjs')
        const boxes = await detectFaces({
          rgba,
          width,
          height,
          run: async (data) => {
            // The number of scans varies with the source and detections.
            // Compare individual 640² calls, including setup on the first.
            const begin = performance.now()
            const out = await s.run({ [s.inputNames[0]]: tensor(data, 640, 640) })
            if (sample.scans?.length < 3) {
              const setup = sample.cold && !sample.scans.length ? creation : 0
              sample.scans.push(performance.now() - begin + setup)
            }
            return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, v.data]))
          },
        })
        return { boxes }
      }
      case 'matte': {
        if (id === 'biref' || id === 'biref-lite')
          return require('./biref.cjs').matte({ rgba, width, height, session: await session(id), tensor })
        const s = await session('modnet')
        const out = await s.run({ input: tensor(rgb(rgba, width * height), width, height) })
        const f = out.output.data
        if (f.length !== width * height || !f.every(Number.isFinite)) throw Error('无效的抠图结果')
        return { mask: Uint8ClampedArray.from(f, (v) => Math.round(v * 255)) }
      }
      case 'detail': {
        const s = await session(id === 'quick' ? 'upscale-quick' : 'upscale')
        const { upscale } = require('./detail/index.cjs')
        const output = { upscaled_image: tensor(new Float32Array(3 * 512 * 512), 512, 512) }
        return upscale({
          model: id === 'quick' ? 'quick' : 'real',
          rgba,
          width,
          height,
          strength: input.strength,
          strengthMap: input.strengthMap,
          onProgress: input.onProgress,
          signal: input.signal ?? new AbortController().signal,
          run: async (data) => {
            const out = await s.run({ image: tensor(data, 128, 128) }, output)
            return out.upscaled_image.data
          },
        })
      }
      case 'tone': {
        const s = await session('smoothing')
        const out = await s.run({ input: tensor(rgb(rgba, width * height), width, height) })
        const blend = out.blend.data
        if (blend.length !== width * height * 3 || !blend.every(Number.isFinite))
          throw Error('匀肤模型输出无效')
        return { blend }
      }
      case 'blemish': {
        const { retouch } = require('./abpn/retouch.cjs')
        return retouch({
          rgba,
          width,
          height,
          detect: async (data) => {
            const s = await session('detector')
            const out = await s.run({ input: tensor(data, 768, 768) })
            return out.probability.data
          },
          repair: async (image, mask) => {
            const s = await session('repair')
            const out = await s.run({ image: tensor(image, 576, 576), mask: tensor(mask, 576, 576, 1) })
            return out.restored.data
          },
        })
      }
      default:
        throw Error('未知任务')
    }
  }
  async function infer(input) {
    if (input.task === 'object' && input.id !== 'sam-decoder') throw Error('无效的选物模型')
    const start = performance.now()
    // Reuse verification only within this request, including a provider
    // retry. Never keep an extra copy of a checkpoint between images.
    let fileError
    const checkpoints = new Map()
    const weights = (id) => {
      if (checkpoints.has(id)) return checkpoints.get(id)
      const location =
        input.task === 'object' && id === 'sam-encoder' ? input.encoderLocation : input.location
      const checkpoint = verified(id, location).catch((error) => {
        fileError = true
        throw error
      })
      if (input.task !== 'object' || !input.compact) checkpoints.set(id, checkpoint)
      return checkpoint
    }
    // Retry only after an error, never run a comparison on the same photo.
    // Timings for the successful attempt exclude previous providers' failures.
    const failed = []
    const plan = attempts(input, providers)
    for (const attempt of plan) {
      const { name, label, deviceId } = attempt
      const combination = input.id + '/' + name + '/' + (deviceId ?? 0)
      if (name !== 'cpu' && !input.retry && unavailable.get(combination) > Date.now()) continue
      const before = resident()
      const began = performance.now()
      const sample = { cold: false }
      let result
      try {
        result = await run(input, name, weights, deviceId, sample)
      } catch (error) {
        await clear()
        if (fileError || input.signal?.aborted || attempt === plan.at(-1)) throw error
        // No file names, driver-specific paths or user data in logs or cache.
        console.warn(label, deviceId ?? '', 'unavailable for', input.id)
        failed.push(attempt)
        continue
      }
      if (name !== 'cpu') unavailable.delete(combination)
      for (const fault of failed) {
        if (fault.name !== 'cpu')
          unavailable.set(input.id + '/' + fault.name + '/' + (fault.deviceId ?? 0), Date.now() + retryDelay)
      }
      const end = performance.now()
      return {
        ...result,
        backend: label,
        ...(deviceId !== undefined ? { deviceId } : {}),
        fallback: input.gpu && !input.cpuFirst &&
          (name === 'cpu' || failed.some((fault) => fault.name !== name)),
        ms: Math.round(end - start),
        cold: sample.cold,
        memoryMiB: Math.max(0, Math.round((resident() - before) / 2 ** 20)),
        ...(input.measure ? { sampleMs: sample.scans ?? end - began, failed } : {}),
      }
    }
    throw Error('本地模型运行失败')
  }
  return { infer, clear }
}
module.exports = { createRuntime }
