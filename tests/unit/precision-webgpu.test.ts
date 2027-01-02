import assert from 'node:assert/strict'
import test from 'node:test'
import { sampleInterval } from '../../src/engine/previewMemory.ts'
import { blank } from '../../src/core/model.ts'
import { defaultFinish } from '../../src/engine/finishing/settings.ts'
import { localDefaults } from '../../src/engine/localAdjust.ts'
import { renderWebGpu, createGpuSession } from '../../src/engine/precision/webgpu.ts'
import { renderPrecision } from '../../src/engine/precision/pipeline.ts'
import { renderCpu } from '../../src/engine/precision/cpu.ts'

const input = { width: 2, height: 1, data: Uint16Array.of(1,2,3,32768,60000,65535), scale: 2 as const }
const edit = blank()

test('WebGPU rejects unsupported stacks before requesting an adapter or returning partial output', async () => {
  const cases = [
    { values: { ...edit.values, sharpness: 18 } },
    { warps: [{ x: .4, y: .6, dx: .2, dy: .1, r: .1 }] },
    { spots: [{ x: .5, y: .5, r: .1 }] },
    { values: { ...edit.values, grain: 20 } },
  ]
  for (const change of cases)
    assert.deepEqual(await renderWebGpu(input, { ...edit, ...change }, 0), { reason: 'effects' })
  const wide = { ...input, width: 33, data: new Uint16Array(33 * 3) }
  assert.deepEqual(await renderWebGpu(wide, edit, 1), { reason: 'limits' })
})

test('Disabled, absent, software, insufficient and failing adapters preserve the CPU result', async (t) => {
  const original = Object.getOwnPropertyDescriptor(navigator, 'gpu')
  const use = (gpu: unknown) => Object.defineProperty(navigator, 'gpu', { configurable: true, value: gpu })
  t.after(() => {
    if (original) Object.defineProperty(navigator, 'gpu', original)
    else Reflect.deleteProperty(navigator, 'gpu')
  })
  const reference = renderCpu(input, edit, 0)
  async function verify(reason: string, hardware = true) {
    const result = await renderPrecision(input, edit, 0, hardware)
    assert.deepEqual(result.backend, { kind: 'cpu', reason })
    assert.deepEqual(result.image, reference)
  }
  use(undefined)
  await verify('disabled', false)
  await verify('unavailable')
  use({ requestAdapter: async () => null })
  await verify('unavailable')
  const adapter = { info: { isFallbackAdapter: true }, features: new Set<string>(), limits: {} }
  use({ requestAdapter: async () => adapter })
  await verify('software')
  adapter.info.isFallbackAdapter = false
  await verify('limits')
  adapter.features.add('core-features-and-limits')
  await verify('limits')
  use({ requestAdapter: async () => { throw Error('GPU process failed') } })
  await verify('device')
})

test('A device without room for the Luma offset replays all curves on the RGB16 CPU path', async t => {
  const original = Object.getOwnPropertyDescriptor(navigator, 'gpu')
  t.after(() => {
    if (original) Object.defineProperty(navigator, 'gpu', original)
    else Reflect.deleteProperty(navigator, 'gpu')
  })
  const limits = new Proxy({}, { get: (_, key) => key === 'maxUniformBufferBindingSize' ? 160 : 2 ** 30 })
  const adapter = { info: {}, limits, features: new Set(['core-features-and-limits']) }
  Object.defineProperty(navigator, 'gpu', {
    configurable: true, value: { requestAdapter: async () => adapter },
  })
  const request = blank()
  request.curves = {
    rgb: [[0, 0], [80, 100], [255, 251]],
    luma: [[0, 5], [142, 87], [255, 229]],
    red: [[0, 2], [170, 186], [255, 249]],
  }
  const result = await renderPrecision(input, request)
  assert.deepEqual(result.backend, { kind: 'cpu', reason: 'limits' })
  assert.deepEqual(result.image, renderCpu(input, request, 0))
  delete request.curves.luma
  assert.notDeepEqual(result.image, renderCpu(input, request, 0))
})

test('Extreme Luma steps keep RGB16 precision through CPU fallback, including reversed steps', async () => {
  const ramp = {
    width: 257, height: 256, transfer: 'srgb' as const, scale: 1 as const,
    data: Uint16Array.from({ length: 257 * 256 * 3 }, (_, i) => Math.floor(i / 3)),
  }
  for (const [a, b] of [[0, 255], [255, 0]]) {
    const request = blank()
    request.curves = { luma: [[0, a], [123, a], [124, b], [255, b]] }
    const result = await renderPrecision(ramp, request)
    assert.deepEqual(result.backend, { kind: 'cpu', reason: 'limits' })
    assert.deepEqual(result.image, renderCpu(ramp, request, 0))
    const segment = result.image.data.subarray(3 * 123 * 257, 3 * 124 * 257)
    assert.ok(new Set(segment).size > 250)
    assert.ok(segment.some(value => value % 257 !== 0))
  }
})

test('Hard masks and finishing replay the complete edit on CPU, never a partial WebGPU frame', async () => {
  const finish = defaultFinish()
  finish.post.exposure = -1
  const local = { ...localDefaults, exposure: 1, saturation: -30, invert: true }
  const base = { ...blank(), local }
  const finished = await renderPrecision(input, { ...base, finish })
  assert.deepEqual(finished.backend, { kind: 'cpu', reason: 'effects' })
  assert.deepEqual(finished.image, renderCpu(input, { ...base, finish }, 0))
  assert.notDeepEqual(finished.image, renderCpu(input, base, 0))
  assert.notDeepEqual(finished.image, renderCpu(input, { ...blank(), finish }, 0))
  for (const kind of ['linear', 'radial', 'luminance'] as const) {
    const hard = { ...base, local: { ...local, kind, feather: 0 } }
    const result = await renderPrecision(input, hard)
    assert.deepEqual(result.backend, { kind: 'cpu', reason: 'effects' })
    assert.deepEqual(result.image, renderCpu(input, hard, 0))
  }
})

test('Neutral portrait and mixer metadata leave WebGPU eligibility unchanged', async () => {
  const portrait = { values: {}, people: {}, bodies: {}, manual: [], landmarks: { faces: [], bodies: [] } }
  const request = { ...blank(), portrait }
  request.values.exposure = -.7
  const neutral = { ...request, mixer: [{ hue: 0, sat: 0, lum: 0 }] }
  const original = structuredClone(neutral)
  const result = await renderPrecision(input, neutral)
  const plain = await renderPrecision(input, { ...request, portrait: undefined })
  assert.deepEqual(result.backend, plain.backend)
  assert.deepEqual(result.image, plain.image)
  assert.deepEqual(neutral, original)
  assert.deepEqual(await renderWebGpu(input, { ...neutral, mixer: [{ hue: 1, sat: 0, lum: 0 }] }, 0),
    { reason: 'effects' })
  assert.deepEqual(result.image, renderCpu(input, request, 0))
  assert.notDeepEqual(result.image, renderCpu(input, blank(), 0))
})

test('Workspace owns the adapter result, releases on close and never changes export policy', async t => {
  const original = Object.getOwnPropertyDescriptor(navigator, 'gpu')
  let attempts = 0
  Object.defineProperty(navigator, 'gpu', { configurable: true, value: {
    requestAdapter: async () => {
      attempts++
      return { info: { isFallbackAdapter: true } }
    },
  } })
  t.after(() => {
    if (original) Object.defineProperty(navigator, 'gpu', original)
    else Reflect.deleteProperty(navigator, 'gpu')
  })
  const session = createGpuSession()
  const reference = renderCpu(input, edit, 0)
  for (const hardware of [false, true, true]) {
    const result = await renderPrecision(input, edit, 0, hardware, session)
    assert.deepEqual(result.backend, { kind: 'cpu', reason: hardware ? 'software' : 'disabled' })
    assert.deepEqual(result.image, reference)
  }
  assert.equal(attempts, 1)
  session.dispose()
  session.dispose()
  const closed = await renderPrecision(input, edit, 0, true, session)
  assert.deepEqual(closed.backend, { kind: 'cpu', reason: 'device' })
  assert.deepEqual(closed.image, reference)
  assert.equal(attempts, 1)
  const direct = await renderPrecision(input, edit)
  assert.deepEqual(direct.backend, { kind: 'cpu', reason: 'software' })
  assert.equal(attempts, 2)
})

test('Closing a workspace while the device is being created destroys the late device', async t => {
  const original = Object.getOwnPropertyDescriptor(navigator, 'gpu')
  const limits = new Proxy({}, { get: () => 2 ** 30 })
  let opening!: () => void, finish!: () => void
  const start = new Promise<void>(resolve => { opening = resolve })
  const hold = new Promise<void>(resolve => { finish = resolve })
  let destroyed = 0
  const adapter = {
    info: {}, limits, features: new Set(['core-features-and-limits']),
    async requestDevice() {
      opening()
      await hold
      return { limits, destroy: () => { destroyed++ } }
    },
  }
  Object.defineProperty(navigator, 'gpu', {
    configurable: true, value: { requestAdapter: async () => adapter },
  })
  t.after(() => {
    if (original) Object.defineProperty(navigator, 'gpu', original)
    else Reflect.deleteProperty(navigator, 'gpu')
  })
  const session = createGpuSession()
  const pending = renderPrecision(input, edit, 0, true, session)
  await start
  const concurrent = await renderPrecision(input, edit, 0, true, session)
  session.dispose()
  finish()
  for (const result of [concurrent, await pending]) {
    assert.deepEqual(result.backend, { kind: 'cpu', reason: 'device' })
    assert.deepEqual(result.image, renderCpu(input, edit, 0))
  }
  assert.equal(destroyed, 1)

  // The recovery deadline must also dispose a device resolving after CPU
  // fallback, without another call to dispose() by the owner.
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const started = Promise.withResolvers<void>()
  const late = Promise.withResolvers<void>()
  adapter.requestDevice = async () => {
    started.resolve()
    await late.promise
    return { limits, destroy: () => { destroyed++ } }
  }
  const retry = renderPrecision(input, edit, 0, true, createGpuSession(input, true))
  await started.promise
  t.mock.timers.tick(sampleInterval)
  const fallback = await retry
  assert.deepEqual(fallback.backend, { kind: 'cpu', reason: 'device' })
  assert.deepEqual(fallback.image, renderCpu(input, edit, 0))
  late.resolve()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(destroyed, 2)
})
