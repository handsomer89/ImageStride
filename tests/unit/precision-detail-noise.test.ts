import assert from 'node:assert/strict'
import { effectBudget, precisionBytes, reservePreviewMemory } from '../../src/engine/previewMemory.ts'
import { tileBytes } from '../../src/engine/precision/gpuBudget.ts'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { compileFunction } from 'node:vm'
import ts from 'typescript'
import { blank, type Photo } from '../../src/core/model.ts'
import { decodeVariant, denoiseKey, developDefaults, type DevelopSettings } from '../../src/engine/develop/settings.ts'
import { fullSize } from '../../src/engine/fullSize.ts'
import { rasters } from '../../src/engine/rasterBudget.ts'
import { PreparedPixels } from '../../src/engine/precision/preparedPixels.ts'
import { gradePlan } from '../../src/engine/precision/cpu.ts'
import { sendJob } from '../../src/engine/precision/sendJob.ts'
import { precisionBudget } from '../../src/engine/precision/policy.ts'
import { previewInput } from '../../src/engine/precision/previewInput.ts'
import { RecentPhotos } from '../../src/engine/precision/recent.ts'
import type { RawLinearFrame } from '../../src/engine/precision/surface.ts'

const area = { x: 0, y: 0, w: 2, h: 1 }
const frame = (size = 12) => ({ width: 2, height: 1, transfer: 'srgb' as const, data: new ArrayBuffer(size) })

test('自动高清仅记账一份完整 RGB16，压力、取消和失效后到达的像素不能再驻留', t => {
  let retained = 0
  t.mock.method(rasters, 'retain', (bytes: number) => {
    retained += bytes
    return () => { retained -= bytes }
  })
  const cache = new PreparedPixels()
  const controller = new AbortController()
  const request = (key: string) => cache.request(key, area, controller.signal)
  try {
    const stale = request('old')!
    const pass = request('new')!
    stale.save!(frame())
    pass.save!(frame(10))
    pass.save!({ ...frame(), width: 1, height: 2 })
    assert.equal(retained, 0)
    pass.save!(frame())
    assert.equal(retained, 12)
    assert.equal(request('new')!.frame?.data.byteLength, 12)
    const release = reservePreviewMemory(1024)
    assert.equal(retained, 0)
    assert.equal(request('new'), undefined)
    release()
    const late = request('late')!
    cache.clear()
    late.save!(frame())
    const aborted = request('aborted')!
    controller.abort()
    aborted.save!(frame())
    assert.equal(retained, 0)
    assert.equal(precisionBudget(24_000_000, { ramGiB: 32, availableGiB: 3 }, false).cache, false)
    assert.equal(precisionBudget(24_000_000, { ramGiB: 32, availableGiB: 9 }, false).cache, true)
  } finally {
    cache.dispose()
  }
})

test('进入后台立即释放自动高清降噪，离开后台后只接受新任务的结果', async () => {
  const document = Object.assign(new EventTarget(), { hidden: false, hasFocus: () => true })
  const window = Object.assign(new EventTarget(), { clearTimeout })
  Object.assign(globalThis, { document, window })
  const signal = new AbortController().signal
  const cache = new PreparedPixels()
  try {
    const request = () => cache.request('pass', area, signal)
    request()!.save!(frame())
    assert.equal(cache.denoised, true)
    document.hidden = true
    document.dispatchEvent(new Event('visibilitychange'))
    assert.equal(cache.denoised, false)
    assert.equal(request(), undefined)
    document.hidden = false
    document.dispatchEvent(new Event('visibilitychange'))
    request()!.save!(frame())
    assert.equal(cache.denoised, true)
    await fullSize.run(undefined, async () => assert.equal(cache.denoised, false), 0)
    const pending = request()!
    cache.dispose()
    pending.save!(frame())
    assert.equal(cache.denoised, false)
  } finally {
    cache.dispose()
    Reflect.deleteProperty(globalThis, 'document')
    Reflect.deleteProperty(globalThis, 'window')
  }
})

test('自动高清改对比度复用未调色 AI 像素。模型、强度、设备和原片修订分别核验，前台输出仍从原片开始', async () => {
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
        prepared: job.save === 'noise' ? { ...job.source, data: new Uint16Array(data.length).fill(456).buffer } : undefined,
      } })
    }
    terminate() {}
  }
  const { input, client } = loadClient(Worker, () => revision, () => hardware, () => adapter)
  const resident = input.rememberSource(photo, { width: 16, height: 8, stride: 96, data: data.buffer } as any, revision)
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
    const loan = resident.borrow()!
    assert.equal(input.canRefineColor(photo), false)
    assert.equal(input.canRefineColor(photo, true), true, '借出时只允许排队重试')
    assert.equal(input.canRefineColor({ ...photo, id: 'other' }, true), false)
    loan.restore(loan.source)
    assert.equal(input.canRefineColor(photo), true)
    assert.deepEqual(await run(), { neural: 60, contrast: 0, pixel: 123 })
    assert.equal(input.canRefineColor(photo), false)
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
    assert.equal(input.canRefineColor(photo, true), false)
    assert.equal(data[0], 123)
  } finally {
    resident.release()
  }
})

function loadClient(Worker: object, revision: () => string, hardwareEnabled = () => false, preferredAdapter = () => 'auto') {
  const deps = {
    default: Worker, tileBytes, effectBudget, precisionBytes, fullSize, rasters, PreparedPixels, littleEndian: true, precisionBudget, gradePlan, sendJob,
    previewInput, denoiseKey, decodeVariant, preferredAdapter, hardwareEnabled,
    desktop: { compact: false, previewMemory: async () => ({ ramGiB: 32, availableGiB: 12 }) },
    checkDimensions() {}, checkNoiseModel() {}, unsupportedEdit() {}, paintLayers() {}, reportOutputError() {},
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
      return new Response(revision())
    }
    compileFunction(outputText, ['require', 'exports', 'window', 'fetch'])(() => deps, api, globalThis, fetch)
    return api
  }
  const input = load<typeof import('../../src/engine/precision/input.ts')>('input')
  Object.assign(deps, input)
  const client = load<typeof import('../../src/engine/precision/client.ts')>('client')
  return { input, client, deps }
}

test('前台导出抢占高清，取消和渲染失败后归还转移的 RAW，不重读原片', async () => {
  const photo = { id: 'test', width: 16, height: 8, raw: true, edit: blank() } as Photo
  const raw = { width: 16, height: 8, stride: 96, data: new ArrayBuffer(768) } as RawLinearFrame
  const pending = Promise.withResolvers<() => void>()
  let terminated = 0
  class Worker {
    onmessage!: (event: object) => void
    postMessage(job: { source: RawLinearFrame; returnInput: boolean }, transfer: ArrayBuffer[]) {
      assert.ok(job.returnInput)
      const original = structuredClone(job.source, { transfer })
      const reply = () => this.onmessage({ data: structuredClone({ original, error: '渲染失败' },
        { transfer: [original.data] }) })
      if (terminated) reply()
      else pending.resolve(reply)
    }
    terminate() { terminated++ }
  }
  const { input, client } = loadClient(Worker, () => 'rev')
  const active = input.rememberSource(photo, raw, 'rev')
  const history = new RecentPhotos<{ revision: string; source?: RawLinearFrame }>(() => {})
  const unbind = input.bindExportHistory(history)
  const preview = new AbortController()
  const controller = new AbortController()
  try {
    assert.ok(fullSize.reserve(preview))
    assert.equal(input.exportResidentRevision(photo), 'rev')
    const result = client.prepareOutput(photo, 0, controller.signal)
    const reply = await pending.promise
    assert.ok(preview.signal.aborted)
    assert.equal(raw.data.byteLength, 0)
    assert.equal(input.exportResidentRevision(photo), undefined)
    controller.abort()
    await assert.rejects(result, { name: 'AbortError' })
    assert.equal(terminated, 0)
    reply()
    assert.equal(terminated, 1)
    assert.ok(input.hasResident(photo))
    history.resize({ bytes: 1024, count: 1, sourceBytes: 768 })
    history.store(input.sourceKey(photo), { revision: 'rev', source: active.release() }, 20)
    await assert.rejects(client.prepareOutput(photo, 0, new AbortController().signal), /渲染失败/)
    assert.equal(input.exportResidentRevision(photo), 'rev')
    assert.equal(history.bytes, 788)
    assert.equal(terminated, 2)
  } finally {
    preview.abort()
    active.release()
    unbind()
    history.clear()
  }
})

test('取消立即返回，但借出 RAW 的 Worker 结束前仍占用整图预算，重试不能提前启动', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const photo = { id: 'test', width: 1024, height: 1024, raw: true, edit: blank() } as Photo
  const workers = new Set<Worker>()
  class Worker {
    onmessage!: (event: object) => void
    onerror!: () => void
    source!: RawLinearFrame
    postMessage(job: { source: RawLinearFrame }, transfer: ArrayBuffer[]) {
      this.source = structuredClone(job.source, { transfer })
      workers.add(this)
    }
    reply() { this.onmessage({ data: { original: this.source, error: '渲染失败' } }) }
    terminate() { workers.delete(this) }
  }
  const { client, deps } = loadClient(Worker, () => 'rev')
  Object.assign(deps, {
    openInput: async () => ({ source: { data: new ArrayBuffer(6) } as RawLinearFrame, restore() {} }),
  })
  const run = (signal: AbortSignal) => client.prepareOutput(photo, 0, signal)
  // The mock desktop has 10 GiB of raster headroom. Leave room for just one job.
  const release = rasters.retain(10 * 1024 ** 3 - photo.width * photo.height * 48)
  const states = []
  try {
    for (const end of ['reply', 'error', 'timeout']) {
      const controller = new AbortController()
      const first = run(controller.signal)
      await setImmediate()
      const [old] = workers
      controller.abort()
      await assert.rejects(first, { name: 'AbortError' })
      const reserved = fullSize.busy()
      const retry = assert.rejects(run(new AbortController().signal), /渲染失败/)
      await setImmediate()
      t.mock.timers.tick(2999)
      states.push([reserved, workers.size])
      if (end === 'reply') old.reply()
      else if (end === 'error') old.onerror()
      else t.mock.timers.tick(1)
      await setImmediate()
      assert.ok(!workers.has(old))
      const [next] = workers
      next.reply()
      await retry
      assert.equal(workers.size, 0)
      assert.equal(fullSize.busy(), false)
    }
    assert.deepEqual(states, [[true, 1], [true, 1], [true, 1]])
  } finally {
    release()
  }
})
