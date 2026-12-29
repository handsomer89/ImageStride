import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import {
  createLayer,
  duplicateLayer,
  paintWhenReady,
  prepareLayers,
  reuseLayerImage,
  resizeLayerCache,
} from '../../src/engine/layers.ts'

const source = (name: string) => 'data:image/png;base64,' + Buffer.from(name).toString('base64')
const tick = () => new Promise<void>((done) => setImmediate(done))

function decoder(t: TestContext, immediate = false) {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'Image')
  const jobs: { finish: () => void; fail: () => void }[] = []
  class ImageStub {
    decode() {
      return new Promise<void>((resolve, reject) => {
        jobs.push({ finish: resolve, fail: () => reject(Error('decode failed')) })
        if (immediate) resolve()
      })
    }
  }
  Object.defineProperty(globalThis, 'Image', { configurable: true, value: ImageStub })
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'Image', original)
    else Reflect.deleteProperty(globalThis, 'Image')
  })
  return jobs
}

test('重开时跳过隐藏素材，显示时画布、缩略图和导出共用解码，撤销屏蔽迟到的图像', async (t) => {
  const jobs = decoder(t)
  const hidden = { ...createLayer('image'), src: source('hidden'), visible: false }
  const shown = { ...hidden, visible: true }
  await prepareLayers([hidden])
  const calls: string[] = []
  paintWhenReady([hidden], () => calls.push('hidden'))
  assert.deepEqual(calls, ['hidden'])
  assert.equal(jobs.length, 0)
  const cancel = paintWhenReady([shown], () => calls.push('stale'))
  paintWhenReady([{ ...shown }], () => calls.push('thumbnail'))
  const exporting = prepareLayers([shown])
  cancel?.()
  paintWhenReady([hidden], () => calls.push('undo'))
  paintWhenReady([shown], () => calls.push('redo'))
  assert.equal(jobs.length, 1)
  assert.deepEqual(calls, ['hidden', 'undo'])
  jobs[0].finish()
  await exporting
  await tick()
  assert.deepEqual(calls, ['hidden', 'undo', 'thumbnail', 'redo'])
  paintWhenReady([shown], () => calls.push('ready'))
  assert.equal(calls.at(-1), 'ready')
  assert.equal(jobs.length, 1)
})

test('超过八张最近素材后，移动、调透明度、复制和切换显示仍同步复用原解码，替换图片时重新解码', async (t) => {
  const jobs = decoder(t, true)
  const rows = Array.from({ length: 10 }, (_, i) => ({ ...createLayer('image'), src: source('item' + i) }))
  await prepareLayers(rows)
  assert.equal(jobs.length, 10)
  let layer = duplicateLayer(rows[0])
  let painted = 0
  for (let i = 0; i < 50; i++) {
    layer = reuseLayerImage(layer, { ...layer, x: i / 50, opacity: 0.75, visible: i % 2 === 1 })
    paintWhenReady([layer], () => painted++)
    assert.equal(painted, i + 1)
  }
  assert.equal(jobs.length, 10)
  const swapped = reuseLayerImage(layer, { ...layer, src: source('new') })
  await prepareLayers([swapped])
  assert.equal(jobs.length, 11)
})

test('过期的解码失败不覆盖新画面，后续可重试同一图片', async (t) => {
  const jobs = decoder(t)
  const row = { ...createLayer('image'), src: source('retry') }
  let painted = 0
  const stop = paintWhenReady([row], () => painted++)
  stop?.()
  jobs[0].fail()
  await tick()
  assert.equal(painted, 0)
  paintWhenReady([row], () => painted++)
  assert.equal(jobs.length, 2)
  jobs[1].finish()
  await tick()
  assert.equal(painted, 1)
})

test('单张损坏时预览等待其他可用素材，导出明确失败以免漏掉图层', async (t) => {
  const jobs = decoder(t)
  const layers = ['损坏素材', '完整素材'].map((name) => ({
    ...createLayer('image'),
    name,
    src: source(name),
  }))
  const warning = t.mock.method(console, 'warn', () => {})
  let painted = 0
  paintWhenReady(layers, () => painted++)
  const exporting = assert.rejects(prepareLayers(layers), /无法读取图片图层「损坏素材」/)
  assert.equal(jobs.length, 2)
  jobs[0].fail()
  await tick()
  assert.equal(painted, 0)
  jobs[1].finish()
  await exporting
  await tick()
  assert.equal(painted, 1)
  assert.equal(warning.mock.callCount(), 1)
  paintWhenReady([layers[1]], () => painted++)
  assert.equal(painted, 2)
  await prepareLayers([{ ...layers[0], visible: false }, layers[1]])
  await prepareLayers([{ ...layers[0], opacity: 0 }, layers[1]])
  assert.equal(jobs.length, 2)
})

test('pressure drops secondary layer lookups without breaking a prepared layer', async t => {
  const jobs = decoder(t)
  const layer = { ...createLayer('image'), src: source('pressure'), visible: true }
  const first = prepareLayers([layer])
  jobs[0].finish()
  await first
  resizeLayerCache(0)
  t.after(() => resizeLayerCache(96 * 1024 ** 2))
  await prepareLayers([layer])
  assert.equal(jobs.length, 1)
  const copy = prepareLayers([{ ...layer }])
  assert.equal(jobs.length, 2)
  jobs[1].finish()
  await copy
})
