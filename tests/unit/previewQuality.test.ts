import assert from 'node:assert/strict'
import test from 'node:test'
import { blank, type Photo } from '../../src/core/model.ts'
import { FullSizeJobs, directPreview } from '../../src/engine/fullSize.ts'
import { developDefaults } from '../../src/engine/develop/settings.ts'
import { fitsPreview, needsDetail } from '../../src/features/editor/previewQuality.ts'
import { visiblePixels } from '../../src/features/editor/pixelWindow.ts'

test('按裁切后物理像素判断是否放大了代理，临界缩放不反复切换', () => {
  const frame = { x: -320, y: -50, w: 1250, h: 860 }
  const pane = { w: 960, h: 720 }
  const ratio = (dpr: number) => visiblePixels(frame, pane, dpr).imageWidth / (3072 * 0.5)
  assert.equal(needsDetail(ratio(1), false), false)
  assert.equal(needsDetail(ratio(1.5), false), true)
  assert.equal(needsDetail(ratio(1.25), true), true)
  assert.equal(needsDetail(ratio(1.25), false), false)
  assert.equal(needsDetail(ratio(1), true), false)
})

test('高清预算按完整底片和可见母版检查，节省模式和 9600 万像素不申请资源', async () => {
  const standard = { width: 6008, height: 4008 }
  const high = { width: 8256, height: 5504 }
  const large = { width: 12008, height: 8008 }
  let checks = 0
  const device = (availableGiB: number, ramGiB = 32, compact = false) => ({
    compact,
    previewMemory: async () => {
      checks++
      return { ramGiB, availableGiB }
    },
  })
  assert.equal(await fitsPreview(large, device(32)), false)
  assert.equal(await fitsPreview(standard, device(20, 32, true)), false)
  assert.equal(await fitsPreview({ width: 18000, height: 400 }, device(32)), false)
  assert.equal(checks, 0)
  assert.equal(await fitsPreview(standard, device(7)), true)
  assert.equal(await fitsPreview(standard, device(6.9)), false)
  assert.equal(await fitsPreview(standard, device(12, 20)), false)
  assert.equal(await fitsPreview(high, device(10.9)), false)
  assert.equal(await fitsPreview(high, device(11)), true)
  assert.equal(await fitsPreview({ width: 3200, height: 2400 }, device(3.9)), false)
  assert.equal(await fitsPreview(standard, undefined, 8), true)
  assert.equal(await fitsPreview(standard, undefined, 4), false)
  assert.equal(await fitsPreview(high, undefined, 8), false)
  const edit = blank()
  edit.crop = { x: 0, y: 0, w: 0.05, h: 0.05 }
  assert.equal(await fitsPreview({ ...high, edit }, device(8)), false)
  edit.layers = [{ visible: true, opacity: 1, master: high }] as typeof edit.layers
  assert.equal(await fitsPreview({ ...standard, edit }, device(8)), false)
  edit.layers![0].visible = false
  assert.equal(await fitsPreview({ ...standard, edit }, device(8)), true)
})

test('只有空白编辑可跳过整图处理，RAW 变体、图层与新增字段均保守合成', () => {
  const photo = { id: 'grid', raw: true, edit: blank() } as Photo
  assert.equal(directPreview(photo), true)
  assert.equal(directPreview({ ...photo, sample: 0 }), false)
  for (const change of [
    { rotation: 1 },
    { mirror: true },
    { develop: { ...developDefaults, fbdd: 1, recover: true } },
    { values: { ...photo.edit.values, grain: 1 } },
    { layers: [{ opacity: 1 }] },
    { warps: [{ dx: 0.6 }] },
    { futureEffect: true },
  ])
    assert.equal(directPreview({ ...photo, edit: { ...photo.edit, ...change } } as Photo), false)
})

test('导出在读取前取消自动高清，前台的最后一个任务结束前不准入新请求', async () => {
  const queue = new FullSizeJobs()
  const preview = new AbortController()
  assert.ok(queue.reserve(preview))
  assert.ok(!queue.reserve(new AbortController()))
  assert.equal(await queue.run(preview.signal, async () => 5), 5)
  assert.ok(!preview.signal.aborted)
  const finish = Promise.withResolvers<void>()
  const first = queue.run(undefined, () => {
    assert.ok(preview.signal.aborted)
    return finish.promise
  })
  await assert.rejects(queue.run(preview.signal, async () => assert.fail('过时请求读取了原片')), { name: 'AbortError' })
  await assert.rejects(queue.run(undefined, async () => { throw Error('offline') }), /offline/)
  const next = new AbortController()
  assert.ok(!queue.reserve(next))
  finish.resolve()
  await first
  assert.ok(queue.reserve(next))
  next.abort()
  assert.ok(queue.reserve(new AbortController()))
})
