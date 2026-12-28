// Offline CPU equivalence test (Linux) or real provider comparison (native).
// Add --device DirectML|CUDA|CoreML [--index 0] to require that exact EP.
// For CUDA, --runtime must be the installed, verified private ORT directory.
// node tests/desktop/vision-perf.mjs --models <folder> [--runtime <verified ORT folder>]
// The optional runtime exercises the downloaded ORT distribution on CPU.
// With no --runtime the helper uses the CPU library shipped with the Node binding.
// The default CPU comparison does not measure GPU performance.
import assert from 'node:assert/strict'
import { fork } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { availableParallelism } from 'node:os'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'

const { values } = parseArgs({ options: {
  device: {type: 'string'}, index: {type:'string',default:'0'},
  models: { type: 'string' }, runtime: { type: 'string' }, worker: { type: 'string' },
} })
assert.ok(values.models)
if (values.device) {
  assert.ok(['DirectML', 'CUDA', 'CoreML'].includes(values.device))
  assert.match(values.index, /^(?:[0-9]|[12][0-9]|3[01])$/)
} else assert.ok(process.platform === 'linux' && process.arch === 'x64')
const require = createRequire(import.meta.url)
const threads = Math.min(8, availableParallelism())
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex')

async function measure(worker) {
  const child = fork(import.meta.filename, [...process.argv.slice(2), '--worker', worker])
  let helperPid, result, peakKiB = 0, helperKiB = 0
  child.on('message', (value) => {
    if (value.helperPid) helperPid = value.helperPid
    else result = value
  })
  function rss(pid) {
    if (!pid) return 0
    try {
      const status = readFileSync('/proc/' + pid + '/status', 'utf8')
      return Number(/^VmRSS:\s+(\d+)/m.exec(status)?.[1] ?? 0)
    } catch (error) {
      if (error.code === 'ENOENT' || error.code === 'ESRCH') return 0
      throw error
    }
  }
  const timer = process.platform === 'linux' && setInterval(() => {
    const amount = rss(helperPid)
    helperKiB = Math.max(helperKiB, amount)
    peakKiB = Math.max(peakKiB, amount + rss(child.pid))
  }, 10)
  try {
    const code = await new Promise((done, fail) => {
      child.once('exit', done)
      child.once('error', fail)
    })
    assert.equal(code, 0)
    if (!timer) return {worker, ...result}
    assert.ok(peakKiB > 0 && (worker !== 'helper' || helperKiB > 0))
    return { worker, ...result, peakMiB: Math.round(peakKiB / 1024), helperPeakMiB: Math.round(helperKiB / 1024) }
  } finally {
    clearInterval(timer)
  }
}

async function run() {
  const { definition } = require('../../desktop/models/manifest.cjs')
  const { createRuntime } = require('../../desktop/ai/runtime.cjs')
  const { denoise } = require('../../desktop/ai/denoise/index.cjs')
  const { helper, verify } = require('../../desktop/ai/cuda/install.cjs')
  // Only observe PIDs created by this disposable process. No host-wide scans.
  const child = require('node:child_process')
  const spawn = child.spawn
  child.spawn = (file, ...args) => {
    const proc = spawn(file, ...args)
    if (file === helper) process.send({ helperPid: proc.pid })
    return proc
  }
  const { openSession } = require('../../desktop/ai/cuda/session.cjs')
  child.spawn = spawn
  const ort = require('onnxruntime-node')
  const tensor = (data, w, h, c = 3) => new ort.Tensor('float32', data, [1, c, h, w])
  const model = definition('denoise')
  const input = {
    id: model.id, task: 'denoise', gpu: false, width: 96, height: 96, strength: 65,
    location: resolve(values.models, model.file),
    rgba: Uint8ClampedArray.from({ length: 96 * 96 * 4 },
      (_, i) => i % 4 === 3 ? 255 : (i * 29 + ((i * 13) >> 7)) & 255),
  }
  const runtime = createRuntime()
  if (values.worker === 'device') {
    const { graphicsAdapters } = require('../../desktop/ai/adapters.cjs')
    const { cardRoute } = require('../../desktop/ai/providers.cjs')
    const cuda = values.device === 'CUDA'
    const available = cuda
      ? await require('../../desktop/ai/cuda/session.cjs').probe(await verify(resolve(values.runtime)))
      : await graphicsAdapters()
    const provider = { DirectML: undefined, CUDA: 'cuda', CoreML: 'coreml' }[values.device]
    const target = available?.find(x => x.provider === provider && x.deviceId === Number(values.index))
    assert.ok(target, 'Requested hardware/provider was not detected')
    input.gpu = true
    input.deviceIds = [cardRoute(target)]
    if (cuda) input.cudaDirectory = resolve(values.runtime)
  }
  let session
  async function infer() {
    if (values.worker !== 'helper') {
      const result = await runtime.infer(input)
      const expected = values.worker === 'device' ? values.device : 'CPU'
      assert.equal(result.backend, expected, 'Requested EP did not run. Do not treat fallback timing as acceleration.')
      return result
    }
    if (!session) {
      const bytes = await readFile(input.location)
      assert.equal(bytes.length, model.bytes)
      assert.equal(sha(bytes), model.sha256)
      const library = values.runtime ? await verify(resolve(values.runtime)) :
        join(require.resolve('onnxruntime-node/package.json'), '..', 'bin/napi-v6/linux/x64/libonnxruntime.so.1')
      session = await openSession(library, 'cpu', threads, bytes, false)
    }
    return denoise({ ...input, tensor, session })
  }
  try {
    let digest
    const times = []
    let first
    const start = performance.now()
    for (let i = 0; i < 5; ++i) {
      const before = performance.now()
      const result = await infer()
      times.push(Math.round(performance.now() - before))
      assert.equal(result.tiles, 1)
      const hash = sha(result.rgba)
      digest ??= hash
      if (!values.device) assert.equal(hash, digest)
      else first ??= Buffer.from(result.rgba).toString('base64')
    }
    const warm = times.slice(1).sort((a, b) => a - b)
    process.send({ nodePeakMiB: Math.round(process.resourceUsage().maxRSS / 1024), first, threads, coldMs: times[0], warmMedianMs: (warm[1] + warm[2]) / 2,
      fiveMs: Math.round(performance.now() - start), times, digest })
  } finally {
    session?.release()
    await runtime.clear()
  }
}

if (values.worker) await run()
else {
  const node = await measure('node')
  if (values.device) {
    const device = await measure('device')
    const a = Buffer.from(node.first, 'base64'), b = Buffer.from(device.first, 'base64')
    delete node.first
    delete device.first
    assert.ok(a.length && a.length === b.length)
    let worst = 0, total = 0
    for (let i = 0; i < a.length; ++i) {
      const error = Math.abs(a[i] - b[i])
      worst = Math.max(error, worst)
      total += error
    }
    console.log(JSON.stringify({ provider:values.device, index:values.index, node, device,
      maxAbsRGBA: worst, meanAbsRGBA: total / a.length }, null, 2))
  } else {
    const helper = await measure('helper')
    assert.equal(node.digest, helper.digest)
    console.log(JSON.stringify({ verifiedRuntime: !!values.runtime, node, helper }, null, 2))
  }
}
