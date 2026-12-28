import assert from 'node:assert/strict'
import test from 'node:test'
import { blank } from '../../src/core/model.ts'
import { defaultFinish } from '../../src/engine/finishing/settings.ts'
import { localDefaults } from '../../src/engine/localAdjust.ts'
import { renderWebGpu } from '../../src/engine/precision/webgpu.ts'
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
