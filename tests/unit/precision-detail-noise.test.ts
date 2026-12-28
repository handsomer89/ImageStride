import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { compileFunction } from 'node:vm'
import ts from 'typescript'
import { blank, type Photo } from '../../src/core/model.ts'
import { decodeVariant, denoiseKey, developDefaults, type DevelopSettings } from '../../src/engine/develop/settings.ts'
import { fullSize } from '../../src/engine/fullSize.ts'
import { reservePreviewMemory } from '../../src/engine/previewMemory.ts'
import { rasters } from '../../src/engine/rasterBudget.ts'
import { DetailNoise, fitsDetailNoise } from '../../src/engine/precision/detailNoise.ts'
import { precisionBudget } from '../../src/engine/precision/policy.ts'
import { previewInput } from '../../src/engine/precision/previewInput.ts'

test('自动高清仅记账一份完整 RGB16，压力、取消和失效后到达的像素不能再驻留', t => {
  let retained = 0
  t.mock.method(rasters, 'retain', (bytes: number) => {
    retained += bytes
    return () => { retained -= bytes }
  })
  const cache = new DetailNoise()
  const controller = new AbortController()
  const request = (key: string) => cache.request(key, 12, controller.signal)
  try {
    const stale = request('old')!
    const pass = request('new')!
    stale.save!(new Uint16Array(6))
    pass.save!(new Uint16Array(5))
    pass.save!(new Uint16Array(7).subarray(0, 6))
    assert.equal(retained, 0)
    pass.save!(new Uint16Array(6))
    assert.equal(retained, 12)
    assert.equal(request('new')!.data?.byteLength, 12)
    const release = reservePreviewMemory(1024)
    assert.equal(retained, 0)
    assert.equal(request('new'), undefined)
    release()
    const late = request('late')!
    cache.clear()
    late.save!(new Uint16Array(6))
    const aborted = request('aborted')!
    controller.abort()
    aborted.save!(new Uint16Array(6))
    assert.equal(retained, 0)
    assert.equal(fitsDetailNoise({ ramGiB: 32, availableGiB: 3 }, 144_000_000), false)
    assert.equal(fitsDetailNoise({ ramGiB: 32, availableGiB: 9 }, 144_000_000), true)
  } finally {
    cache.dispose()
  }
})

test('进入后台立即释放自动高清降噪，离开后台后只接受新任务的结果', async () => {
  const document = Object.assign(new EventTarget(), { hidden: false, hasFocus: () => true })
  const window = Object.assign(new EventTarget(), { clearTimeout })
  Object.assign(globalThis, { document, window })
  const signal = new AbortController().signal
  const cache = new DetailNoise()
  try {
    const request = () => cache.request('pass', 12, signal)
    request()!.save!(new Uint16Array(6))
    assert.equal(cache.bytes, 12)
    document.hidden = true
    document.dispatchEvent(new Event('visibilitychange'))
    assert.equal(cache.bytes, 0)
    assert.equal(request(), undefined)
    document.hidden = false
    document.dispatchEvent(new Event('visibilitychange'))
    request()!.save!(new Uint16Array(6))
    assert.equal(cache.bytes, 12)
    await fullSize.run(undefined, async () => assert.equal(cache.bytes, 0), 0)
    const pending = request()!
    cache.dispose()
    pending.save!(new Uint16Array(6))
    assert.equal(cache.bytes, 0)
  } finally {
    cache.dispose()
    Reflect.deleteProperty(globalThis, 'document')
    Reflect.deleteProperty(globalThis, 'window')
  }
})

test('自动高清改对比度复用未调色 AI 像素。模型、强度、设备和原片修订分别核验，手动检查仍从原片开始', async () => {
  const frames: Array<{ neural: number; contrast: number; pixel: number }> = []
  let revision = 'initial', adapter = 'auto', hardware = true
  const photo = { id: 'test', width: 16, height: 8, raw: true, edit: blank() } as Photo
  const develop: DevelopSettings = { ...developDefaults, model: 'drunet', neural: 60 }
  photo.edit.develop = develop
  const data = new Uint16Array(16 * 8 * 3).fill(123)
  // Exercise the real client, pressure notifications and RAW cache without
  // model weights, a camera file or a full-size image. Mock the worker reply.
  class Worker {
    onmessage!: (event: object) => void
    postMessage(job: any) {
      const pixel = new Uint16Array(job.source.data)[0]
      frames.push({ neural: job.edit.develop.neural, contrast: job.edit.values.contrast, pixel })
      this.onmessage({ data: {
        result: { width: 16, height: 8, backend: { kind: 'cpu' } },
        original: job.returnInput ? job.source : undefined,
        denoised: job.saveNoise ? new Uint16Array(data.length).fill(456) : undefined,
      } })
    }
    terminate() {}
  }
  const deps = {
    default: Worker, fullSize, rasters, DetailNoise, fitsDetailNoise, precisionBudget,
    previewInput, denoiseKey, decodeVariant, preferredAdapter: () => adapter, hardwareEnabled: () => hardware,
    desktop: { compact: false, previewMemory: async () => ({ ramGiB: 32, availableGiB: 12 }) },
    checkDimensions() {}, checkNoiseModel() {}, unsupportedEdit() {}, paintLayers() {},
    loadBackgroundMaster() {}, connectNoise() {}, usesByteAssets() { return false },
  }
  function load<T>(name: string) {
    const api = {} as T
    const path = new URL('../../src/engine/precision/' + name + '.ts', import.meta.url)
    const { outputText } = ts.transpileModule(readFileSync(path, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    })
    const fetch = async (url: string) => {
      assert.equal(url, '/linear-revision/test')
      return new Response(revision)
    }
    compileFunction(outputText, ['require', 'exports', 'window', 'fetch'])(() => deps, api, globalThis, fetch)
    return api
  }
  const input = load<typeof import('../../src/engine/precision/input.ts')>('input')
  Object.assign(deps, input)
  const client = load<typeof import('../../src/engine/precision/client.ts')>('client')
  const resident = input.rememberRaw(photo, { width: 16, height: 8, stride: 96, data: data.buffer } as any, revision)
  const run = async (automatic = true) => {
    const controller = new AbortController()
    if (automatic) assert.ok(fullSize.reserve(controller))
    try {
      const frame = await client.preparePrecision(photo, 0, controller.signal)
      frame.release()
      return frames.at(-1)
    } finally {
      controller.abort()
    }
  }
  try {
    assert.deepEqual(await run(), { neural: 60, contrast: 0, pixel: 123 })
    photo.edit.values.contrast = 15
    assert.deepEqual(await run(), { neural: 0, contrast: 15, pixel: 456 })
    develop.neural = 30
    assert.equal((await run())?.neural, 30)
    develop.model = 'denoise'
    assert.equal((await run())?.neural, 30)
    adapter = 'cuda'
    assert.equal((await run())?.neural, 30)
    hardware = false
    assert.equal((await run())?.neural, 30)
    assert.equal((await run())?.pixel, 456)
    develop.fbdd = 1
    await assert.rejects(run(), /当前资源不足/)
    develop.fbdd = 0
    assert.equal((await run())?.pixel, 456)
    assert.deepEqual(await run(false), { neural: 30, contrast: 15, pixel: 123 })
    assert.equal((await run())?.neural, 30)
    revision = 'replaced'
    await assert.rejects(run(), /当前资源不足/)
    assert.equal(input.hasResident(photo), false)
    assert.equal(data[0], 123)
  } finally {
    resident.release()
  }
})
