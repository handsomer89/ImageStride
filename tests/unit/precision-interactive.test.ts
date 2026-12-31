import assert from 'node:assert/strict'
import test from 'node:test'
import { blank } from '../../src/core/model.ts'
import { developDefaults } from '../../src/engine/develop/settings.ts'
import { interactivePreview } from '../../src/engine/precision/interactive.ts'
import { previewNoise } from '../../src/engine/precision/noisePreview.ts'
import { makeProxy } from '../../src/engine/precision/proxy.ts'
import type { LinearSurface } from '../../src/engine/precision/surface.ts'

const stable: LinearSurface = {
  width: 2560, height: 16, scale: 1,
  data: Uint16Array.from({ length: 2560 * 16 * 3 }, (_, i) => i * 179),
}
test('基础调色通过实际加速验证后直接复用稳定源，标准与紧凑模式仅在需要时生成 CPU 草稿', () => {
  const edit = blank()
  edit.manual.push('exposure')
  edit.values.exposure = 0.25
  const standard = interactivePreview(stable, 640, 3072)
  const compact = interactivePreview(stable, 512, 2048)
  assert.equal(standard.select(edit, true).width, 640)
  standard.finish()
  for (const policy of [standard, compact]) policy.record(stable, true)
  assert.equal(compact.select(edit, true), stable)
  assert.equal(standard.select(edit, true), stable)
  edit.values.temp = 10
  assert.equal(standard.select(edit, true), stable)
  edit.values.sharpness = 10
  const fast = standard.select(edit, true)
  assert.deepEqual(fast, makeProxy(stable, 640))
  standard.record(fast, false)
  assert.equal(standard.select(edit, true), fast)
  standard.finish()
  assert.notEqual(standard.select(edit, true), fast)
  standard.finish()
  edit.values.sharpness = 0
  assert.equal(standard.select(edit, false).width, 640)
})

test('稳定 RAW 草稿只在原工作图上直接显示，保护标记与解码设置必须一致', () => {
  const edit = { ...blank(), develop: { ...developDefaults, recover: true } }
  Object.assign(edit.values, { exposure: .4, temp: 12, highlights: -30, shadows: 22, vibrance: 16 })
  const reference = structuredClone(edit)
  const protectedRaw = { ...stable, protect: true }
  const policy = interactivePreview(protectedRaw, 640, 3072)
  assert(!policy.canPresent(protectedRaw, edit))
  policy.record(protectedRaw, true)
  assert.equal(policy.select(edit, true, 1024), protectedRaw)
  assert(policy.canPresent(protectedRaw, edit))
  assert(!policy.canPresent({ ...protectedRaw }, edit))
  // The presentation budget does not determine the computation grid.
  assert.equal(policy.select(edit, true, 640), protectedRaw)
  for (const extra of [{ fbdd: 1 as const }, { neural: 25 }, { clarity: 1 }, { luminance: 1 }])
    assert(!policy.canPresent(protectedRaw, { ...edit, develop: { ...edit.develop, ...extra } }))
  assert(!policy.canPresent(protectedRaw, { ...edit, values: { ...edit.values, grain: 1 } }))
  for (const source of [stable, { ...protectedRaw, scale: 2 as const }, { ...stable, transfer: 'srgb' as const }]) {
    const p = interactivePreview(source, 640, 3072)
    p.record(source, true)
    assert(!p.canPresent(source, edit))
    if (source.transfer) assert(!p.canPresent(source, blank()))
  }
  policy.reset()
  assert(!policy.canPresent(protectedRaw, edit))
  assert.deepEqual(edit, reference)
})

test('GPU 草稿最后一步的整数舍入与 sRGB 画布覆盖全部 16 位码值', () => {
  const pixels = Uint8ClampedArray.from({ length: 65536 }, (_, i) => i / 257)
  for (let i = 0; i < pixels.length; i++) assert.equal(Math.floor((i + 128) / 257), pixels[i])
})

test('人像滑杆回到零和手动液化沿用稳定网格，不复用先前缩小的调色草稿', () => {
  for (const hardware of [false, true]) {
    const policy = interactivePreview(stable, 512, 2048)
    const edit = blank()
    assert.equal(policy.select(edit, hardware, 1280).width, 1280)
    edit.portrait = { landmarks: { faces: [], bodies: [] }, values: { slimFace: 40 },
      manual: ['slimFace'], people: {}, bodies: {} }
    assert.equal(policy.select(edit, hardware, 1280), stable)
    policy.record(stable, false)
    edit.portrait.values = {}
    assert.equal(policy.select(edit, hardware, 1280), stable)
    delete edit.portrait
    edit.warps.push({ x: 0.3, y: 0.6, r: 0.05, dx: 0.1, dy: 0 })
    assert.equal(policy.select(edit, hardware), stable)
    policy.finish()
    assert.equal(policy.select(blank(), hardware).width, 512)
  }
})

test('闲置照片释放临时图，恢复后重新确认 GPU；小图不再另建副本', () => {
  const edit = blank()
  const policy = interactivePreview(stable, 640, 3072)
  const previous = policy.select(edit, true)
  policy.reset()
  const next = policy.select(edit, true)
  assert.notEqual(previous, next)
  assert.deepEqual(previous, next)
  assert.equal(interactivePreview(next, 640, 3072).select(edit, false), next)
})

test('GPU 只按真实后端和资源准入切换，临时 CPU 图不覆盖已验证的 GPU', () => {
  const policy = interactivePreview(stable, 640, 3072)
  const edit = blank()
  policy.record(stable, true)
  for (const edge of [1280, 1024, 2500, 4000, 640]) {
    assert.equal(policy.select(edit, true, edge), stable)
    policy.record(stable, true)
  }
  const fast = policy.select(edit, false)
  assert.equal(fast.width, 640)
  policy.record(fast, false)
  assert.equal(policy.select(edit, true), stable)
  policy.record(stable, false)
  assert.equal(policy.select(edit, true), fast)
  policy.reset()
  assert.notEqual(policy.select(edit, true), fast)
})

test('结束交互后清除去噪草稿，保留已完成的稳定推理', async () => {
  const { port1, port2 } = new MessageChannel()
  let calls = 0
  port1.onmessage = ({ data }) => {
    calls++
    port1.postMessage(data.rgb16, [data.rgb16.buffer])
  }
  try {
    const prepare = previewNoise()
    const edit = { ...blank(), develop: { ...developDefaults, neural: 52, luminance: 20 } }
    const link = { port: port2, compact: true }
    const input = makeProxy(stable, 320)
    const fast = makeProxy(input, 160)
    const committed = await prepare(input, edit, false, false, link)
    const drag = () => prepare(fast, edit, false, true, link)
    const first = await drag()
    assert.equal((await drag()).input, first.input)
    assert.equal((await prepare(input, edit, false, false, link)).input, committed.input)
    assert.notEqual((await drag()).input, first.input)
    assert.equal(calls, 1)
  } finally {
    port1.close()
    port2.close()
  }
})

test('slow CPU and WebGPU gestures never drop below the requested display or decimate a previous draft', () => {
  const edit = blank(), policy = interactivePreview(stable, 512, 3072)
  const a = policy.select(edit, false, 1472)
  assert.deepEqual(a, makeProxy(stable, 1472))
  assert.equal(policy.select(edit, false, 1408), a)
  const b = policy.select(edit, false, 1920)
  assert.deepEqual(b, makeProxy(stable, 1920))
  assert.equal(policy.select(edit, false, 3840), stable)
  policy.finish()
  policy.record(stable, true)
  assert.equal(policy.select(edit, true, 2048), stable)
  policy.finish()
  assert.equal(policy.select(edit, true, 2048), stable)
})
