import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { setImmediate as turn } from 'node:timers/promises'
import test, { type TestContext } from 'node:test'
import { makeDng } from '../fixtures/dng.mjs'

const require = createRequire(import.meta.url)
const events = require('../../desktop/diagnostics/events.cjs')
const privateText = 'TEST_PRIVATE_TEXT'

// Capture arguments before the journal's independent allow-list and coalescing.
function capture(t: TestContext) {
  const rows: { event: string; fields: Record<string, unknown> }[] = []
  t.mock.method(events, 'record', (event: string, fields: Record<string, unknown>) => {
    rows.push({ event, fields })
  })
  t.after(() => assert.ok(!JSON.stringify(rows).includes(privateText)))
  return rows
}

async function folder(t: TestContext, base = tmpdir()) {
  await mkdir(base, { recursive: true })
  const dir = await mkdtemp(join(base, 'stride-diag-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}

test('RAW 只记录全尺寸解码结果，隐藏文件名、未知后缀和相机信息，取消不报错', async (t) => {
  const raw = require('../../desktop/raw.cjs')
  const rows = capture(t)
  const dir = await folder(t)
  const file = join(dir, privateText + '.DNG')
  await writeFile(file, makeDng())
  await raw.indexRaw(file)
  await assert.rejects(raw.decodeRaw(file, 0, undefined, false, { signal: AbortSignal.abort() }))
  assert.equal(rows.length, 0)
  await raw.decodeRaw(file, 1, undefined, true)
  assert.equal(rows[0].event, 'raw.done')
  const { backend, ms } = rows[0].fields
  assert.ok(backend === 'libraw-native' || backend === 'libraw-wasm')
  assert.ok(Number.isFinite(ms))
  assert.deepEqual(rows[0].fields, {
    backend, ms, format: 'dng', linear: false, fbdd: 1, recover: true,
    fallback: backend === 'libraw-wasm',
    version: backend === 'libraw-native' ? '0.22.3-Release' : '0.22.1-Release',
  })
  await assert.rejects(raw.decodeRaw(join(dir, 'missing.' + privateText)))
  assert.equal(rows.length, 2)
  assert.equal(rows[1].event, 'raw.failed')
  assert.equal(rows[1].fields.code, 'ENOENT')
  assert.equal(Object.hasOwn(rows[1].fields, 'format'), false)
})

test('原生 RAW 已知失败与异常退出分开，WASM 成功回退仍保留崩溃线索', {
  skip: process.platform !== 'linux' || process.arch !== 'x64',
}, async (t) => {
  const rows = capture(t)
  // Only the isolated copy sees the synthetic helper. The real binary is untouched.
  const dir = await folder(t, join(process.cwd(), '.cache'))
  const desktop = join(dir, 'desktop')
  await cp('desktop/raw', join(desktop, 'raw'), { recursive: true })
  await cp('desktop/raw.cjs', join(desktop, 'raw.cjs'))
  await mkdir(join(desktop, 'diagnostics'))
  const entry = require.resolve('../../desktop/diagnostics/events.cjs')
  await writeFile(join(desktop, 'diagnostics/events.cjs'), 'module.exports = require(' + JSON.stringify(entry) + ')')
  const bin = join(dir, '.cache/native-raw/linux-x64')
  await mkdir(bin, { recursive: true })
  const helper = join(bin, 'imagestride-raw')
  const file = join(dir, privateText + '.dng')
  await writeFile(file, makeDng())
  const raw = require(join(desktop, 'raw.cjs'))
  await writeFile(helper, '#!/bin/sh\nexit 5\n', { mode: 0o700 })
  await raw.decodeRawLinear(file)
  assert.equal(rows[0].fields.backend, 'libraw-wasm')
  assert.equal(rows[0].fields.linear, true)
  assert.equal(rows[0].fields.fallback, true)
  await writeFile(helper, '#!/bin/sh\nexit 73\n')
  await raw.decodeRaw(file)
  assert.deepEqual(rows.map((row) => row.event), ['raw.done', 'raw.crash', 'raw.done'])
  assert.equal(rows[1].fields.exitCode, 73)
  assert.equal(rows[1].fields.backend, 'libraw-native')
  assert.equal(rows[2].fields.backend, 'libraw-wasm')
  assert.equal(rows[2].fields.fallback, true)
})

test('RGB16 多块推理只记录首块和实际回退，后续分块故障不丢失', async (t) => {
  const { createInference } = require('../../desktop/ai/client.cjs')
  const rows = capture(t)
  const worker = Object.assign(new EventEmitter(), { postMessage() {}, kill() { this.emit('exit', 0) } })
  const client = createInference({
    utilityProcess: { fork: () => worker },
    store: { path: async () => privateText },
  })
  t.after(() => client.close())
  for (let x = 0; x < 5; x++) {
    const result = client.infer({
      task: 'denoise', gpu: true, strength: 10, width: 16, height: 16,
      rgb16: new Uint16Array(16 * 16 * 3), transfer: 'linear',
      denoiseWindow: { x: 0, y: 0, fullWidth: 16, fullHeight: 16 },
      rect: { x, y: 0, w: 1, h: 16 },
    })
    await turn()
    if (x === 4) {
      worker.emit('message', { error: privateText })
      await assert.rejects(result)
    } else {
      worker.emit('message', { backend: x >= 2 ? 'CPU' : 'DirectML', fallback: x >= 2, ms: 5 + x })
      await result
    }
  }
  const common = { task: 'denoise', model: 'denoise', compact: false, linear: true }
  assert.deepEqual(rows, [
    { event: 'inference.done', fields: { ...common, backend: 'DirectML', ms: 5, fallback: false } },
    { event: 'inference.done', fields: { ...common, backend: 'CPU', ms: 7, fallback: true } },
    { event: 'inference.failed', fields: { ...common, code: 'ERR_INFERENCE' } },
  ])
})

test('ONNX 只记录一次推理结果，不复制像素、进度、请求标识、路径或异常原文', async (t) => {
  const { createInference } = require('../../desktop/ai/client.cjs')
  const rows = capture(t)
  class Utility extends EventEmitter {
    postMessage() {}
    kill() { this.emit('exit', 1) }
  }
  let worker: Utility
  const client = createInference({
    utilityProcess: { fork: () => (worker = new Utility()) },
    store: { path: async () => privateText },
    compact: true,
  })
  t.after(() => client.close())
  const input = {
    task: 'denoise', variant: 'drunet', gpu: true, width: 16, height: 16,
    strength: 40, rgba: new Uint8Array(1024), requestId: randomUUID(),
  }
  const run = async (send: (proc: Utility) => void) => {
    const result = client.infer(input)
    await turn()
    send(worker)
    return result
  }
  await run((proc) => {
    proc.emit('message', { progress: { done: 1, total: 2 } })
    proc.emit('message', { backend: 'CPU', ms: 29, fallback: true, rgba: input.rgba, device: privateText })
  })
  await assert.rejects(run((proc) => proc.emit('message', { error: privateText })))
  await assert.rejects(run((proc) => proc.emit('exit', 17)))
  await assert.rejects(run(() => client.cancel(input.requestId)))
  const common = { task: 'denoise', model: 'drunet', compact: true }
  assert.deepEqual(rows, [
    { event: 'inference.done', fields: { ...common, backend: 'CPU', ms: 29, fallback: true } },
    { event: 'inference.failed', fields: { ...common, code: 'ERR_INFERENCE' } },
    { event: 'inference.crash', fields: { ...common, code: 'ERR_CHILD_PROCESS_EXITED', exitCode: 17 } },
  ])
})

test('模型服务复用现有显卡探测，下载进度和错误原文不写入诊断', async (t) => {
  const rows = capture(t)
  const profile = await folder(t)
  const cards = [{ vendor: 'intel' }]
  const adapters = t.mock.method(events, 'adapters', () => {})
  const query = t.mock.method(require('../../desktop/ai/adapters.cjs'), 'graphicsAdapters', async () => cards)
  let publish: (event: object) => void
  t.mock.method(require('../../desktop/models/store.cjs'), 'createModelStore', (options: { onEvent: typeof publish }) => {
    publish = options.onEvent
    return { list: async () => [], close() {} }
  })
  const { createModelService } = require('../../desktop/models/service.cjs')
  const win = Object.assign(new EventEmitter(), { isDestroyed: () => false, webContents: { send() {} } })
  const service = createModelService({ win, app: { getPath: () => profile } })
  t.after(() => service.close())
  await service.handlers.modelList()
  await service.handlers.modelList()
  assert.equal(query.mock.callCount(), 1)
  assert.equal(adapters.mock.callCount(), 1)
  assert.deepEqual(adapters.mock.calls[0].arguments, [cards])
  publish!({ state: 'downloading', id: 'face', received: 10 })
  publish!({ state: 'error', id: 'face', error: privateText })
  assert.deepEqual(rows, [{ event: 'model.failed', fields: { model: 'face' } }])
})

test('生成进程提前退出、引擎故障、取消互不混淆，提示词与标准错误不出进程边界', async (t) => {
  const { createWorkerPool } = require('../../desktop/generation/worker.cjs')
  const rows = capture(t)
  const dir = await folder(t)
  const controller = new AbortController()
  const input = {
    runtime: { root: dir, python: privateText, device: 'cpu' }, script: privateText, folder: dir,
    signal: controller.signal, frames: [], weights: {}, plan: { width: 1, height: 1, compact: true, prompt: privateText },
  }
  for (const outcome of ['start', 'crash', 'error', 'unknown', 'cancel']) {
    const pool = createWorkerPool({
      launch: () => {
        const proc = Object.assign(new EventEmitter(), {
          stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
          kill: () => queueMicrotask(() => proc.emit('close', 1)),
        })
        if (outcome === 'start') queueMicrotask(() => proc.emit('error', Error(privateText)))
        proc.stdin.once('data', () => queueMicrotask(() => {
          proc.stderr.write(privateText)
          if (outcome === 'crash') proc.emit('close', 15)
          else if (outcome === 'cancel') controller.abort()
          else {
            const code = outcome === 'error' ? 'memory' : privateText
            proc.stdout.write(JSON.stringify({ stage: 'error', code, text: privateText }) + '\n')
          }
        }))
        return proc
      },
    })
    await assert.rejects(pool.run(input))
    await pool.close()
  }
  assert.deepEqual(rows, [
    { event: 'generation.failed', fields: { code: 'ERR_PROCESS_START' } },
    { event: 'generation.crash', fields: { code: 'ERR_CHILD_PROCESS_EXITED', exitCode: 15, compact: true } },
    { event: 'generation.failed', fields: { code: 'ERR_MEMORY', compact: true } },
    { event: 'generation.failed', fields: { code: 'ERR_RUNTIME', compact: true } },
  ])
})
