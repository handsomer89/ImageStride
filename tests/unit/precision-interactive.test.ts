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
test('基础调色通过实际加速验证后直接复用稳定源，CPU 和节省模式按需缩小', () => {
  const edit = blank()
  edit.manual.push('exposure')
  edit.values.exposure = 0.25
  const standard = interactivePreview(stable, 640, 3072)
  const compact = interactivePreview(stable, 512, 2048)
  assert.equal(standard.select(edit, true).width, 640)
  standard.finish()
  for (const policy of [standard, compact]) policy.record(false, stable, true, 90)
  assert.equal(compact.select(edit, true).width, 512)
  assert.equal(standard.select(edit, true), stable)
  edit.values.temp = 10
  assert.equal(standard.select(edit, true), stable)
  edit.values.sharpness = 10
  const fast = standard.select(edit, true)
  assert.deepEqual(fast, makeProxy(stable, 640))
  standard.record(true, fast, false, 120)
  assert.equal(standard.select(edit, true), fast)
  standard.finish()
  assert.notEqual(standard.select(edit, true), fast)
  standard.finish()
  edit.values.sharpness = 0
  assert.equal(standard.select(edit, false).width, 640)
})

test('人像滑杆回到零和手动液化沿用稳定网格，不复用先前缩小的调色草稿', () => {
  for (const hardware of [false, true]) {
    const policy = interactivePreview(stable, 512, 2048)
    const edit = blank()
    assert.equal(policy.select(edit, hardware, 1280).width, 1280)
    edit.portrait = { landmarks: { faces: [], bodies: [] }, values: { slimFace: 40 },
      manual: ['slimFace'], people: {}, bodies: {} }
    assert.equal(policy.select(edit, hardware, 1280), stable)
    policy.record(true, stable, false, 120)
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

test('连续两帧慢、单次明显卡顿或 GPU 回退时同一轮降档，松手后可恢复', () => {
  const policy = interactivePreview(stable, 640, 3072)
  const edit = blank()
  for (const timings of [[55, 15, 42, 60], [90], [0]]) {
    policy.record(false, stable, true, 90)
    for (const elapsed of timings) {
      assert.equal(policy.select(edit, true), stable)
      policy.record(true, stable, !!elapsed, elapsed)
    }
    const fast = policy.select(edit, true)
    assert.equal(fast.width, 640)
    assert.equal(policy.select(edit, true), fast)
    policy.finish()
  }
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
  policy.record(true, stable, true, 125)
  assert.equal(policy.select(edit, true, 2048).width, 2048)
  policy.finish()
  assert.equal(policy.select(edit, true, 2048), stable)
})
