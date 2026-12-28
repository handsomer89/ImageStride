import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { compileFunction } from 'node:vm'
import ts from 'typescript'
import { developDefaults } from '../../src/engine/develop/settings.ts'
import { blank } from '../../src/core/model.ts'
import { networkInput } from '../../src/engine/precision/noiseNetwork.ts'
import { denoiseFailure, inferenceMessage } from '../../src/platform/inferenceError.ts'
import { translate } from '../../src/i18n/index.ts'
import { validRequest } from '../../desktop/ai/client.cjs'
import { denoise } from '../../desktop/ai/denoise/index.cjs'

// Exercise real channel transfers and the renderer bridge without launching
// Electron. Only desktop inference, model readiness and progress are faked.
function fixture() {
  const entered = Promise.withResolvers<string>()
  const pending = Promise.withResolvers<void>()
  const stopped: string[] = []
  let released = 0
  const source = new URL('../../src/engine/precision/noiseBridge.ts', import.meta.url)
  const { outputText } = ts.transpileModule(readFileSync(source, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  })
  const bridge = {} as typeof import('../../src/engine/precision/noiseBridge.ts')
  const imports = {
    inferenceMessage,
    desktop: {
      compact: true,
      onDetailProgress: () => () => { released++ },
      inference: async (data: { requestId: string }) => {
        assert.equal(validRequest(data, true), true)
        entered.resolve(data.requestId)
        return pending.promise
      },
      inferenceStop: async (id: string) => { stopped.push(id); pending.reject(Error('cancelled')) },
    },
    preferredAdapter: () => 'cpu',
    samplingEnabled: () => false,
    installed: (model: string) => model === 'drunet',
    tr: (s: string) => s,
    fullSize: { run: (_signal: AbortSignal, task: () => Promise<unknown>) => task() },
    networkCapable: (width: number, height: number) => width * height <= 64_000_000 && width <= 12000,
  }
  compileFunction(outputText, ['require', 'exports'])(() => imports, bridge)
  return { bridge, stopped, entered: entered.promise, fail: pending.reject, released: () => released }
}

test('工作区传回已知的超时分类，界面不显示 IPC 方法或内部路径', { timeout: 5000 }, async () => {
  const { bridge, entered, fail, released, stopped } = fixture()
  const edit = { ...blank(), develop: { ...developDefaults, neural: 60, model: 'drunet' as const } }
  const noise = bridge.connectNoise(edit, true, new AbortController().signal, () => {})!
  const pixels = { width: 30, height: 10, data: new Uint16Array(900), scale: 1 as const }
  const job = networkInput(pixels, edit, noise.link)
  await entered
  const timeout = Error("Error invoking remote method 'studio:inference': Error: 推理超时")
  fail(timeout)
  try {
    await assert.rejects(job, /AI 降噪失败/)
    assert.equal(noise.failure, '推理超时')
    assert.equal(denoiseFailure(timeout), denoiseFailure(Error(noise.failure)))
    assert.match(translate('en-US', denoiseFailure(timeout)), /timed out/)
    assert.equal(inferenceMessage(Error("Error invoking remote method 'studio:inference': Error: 推理进程意外退出")), '推理进程意外退出')
    assert.equal(inferenceMessage(Error('模型内部路径 /private/image')), '本地模型运行失败')
    assert.equal(denoiseFailure(Error('模型内部路径 /private/image')), 'AI 降噪失败，预览尚未更新')
  } finally {
    noise.close()
    noise.link.port.close()
  }
  assert.deepEqual(stopped, [])
  assert.equal(released(), 1)
})

test('precision model availability reports the recipe model and keeps the 64 MP / 12000 px limit', () => {
  const { bridge } = fixture()
  const edit = { ...blank(), develop: { ...developDefaults, neural: 64, model: 'drunet' as const } }
  bridge.checkNoiseModel(edit, 8000, 8000)
  assert.throws(() => bridge.checkNoiseModel(edit, 8001, 8000), /6400/)
  assert.throws(() => bridge.checkNoiseModel(edit, 12001, 100), /12000/)
  assert.throws(() => bridge.checkNoiseModel({ ...edit, develop: { ...developDefaults, neural: 40 } }, 500, 220), /NAFNet/)
  bridge.checkNoiseModel(blank(), 12008, 8008)
})

test('cancelling a high precision inference stops only its request and wakes the review worker', { timeout: 5000 }, async () => {
  const { bridge, stopped, entered, released } = fixture()
  const edit = { ...blank(), develop: { ...developDefaults, neural: 60, model: 'drunet' as const } }
  const controller = new AbortController()
  const noise = bridge.connectNoise(edit, true, controller.signal, () => {})!
  const pixels = { width: 30, height: 10, data: new Uint16Array(900), scale: 1 as const }
  const job = networkInput(pixels, edit, noise.link)
  const requestId = await entered
  controller.abort()
  noise.close()
  await assert.rejects(job, /AI 降噪失败/)
  assert.deepEqual(stopped, [requestId])
  assert.equal(released(), 1)
  assert.equal(pixels.data.byteLength, 1800)
  noise.link.port.close()
})

test('utility and IPC reject ambiguous, mislabeled or non-minimal RGB16 messages', async () => {
  const width = 6, height = 4
  const bytes = width * height * 6
  const packet = {
    task: 'denoise', transfer: 'linear', strength: 0, gpu: false,
    rgb16: new Uint16Array(bytes / 2), width, height, rect: { x: 0, y: 0, w: width, h: height },
    denoiseWindow: { x: 0, y: 0, fullWidth: width, fullHeight: height },
  }
  assert.equal(validRequest(packet), true)
  assert.deepEqual((await denoise(packet)).rgb16, packet.rgb16)
  for (const patch of [
    { rgb16: new Float32Array(bytes / 4) },
    { rgb16: new Uint8Array(bytes) },
    { rgb16: new Uint16Array(new SharedArrayBuffer(bytes)) },
    { rgb16: new Uint16Array(new ArrayBuffer(bytes, { maxByteLength: bytes * 2 })) },
    { rgb16: new Uint16Array(bytes / 2 + 1).subarray(1) },
    { rgb16: new Uint16Array(bytes / 2 + 1).subarray(0, -1) },
    { denoiseWindow: undefined }, { rect: undefined }, { width: 0 }, { width: 2817 },
    { denoiseWindow: { ...packet.denoiseWindow, noiseBin: 9 } },
    { transfer: 'linear-p3' }, { transfer: undefined }, { rgba: new Uint8ClampedArray(width * height * 4) },
  ]) {
    assert.equal(validRequest({ ...packet, ...patch }), false)
    await assert.rejects(denoise({ ...packet, ...patch }))
  }
})
