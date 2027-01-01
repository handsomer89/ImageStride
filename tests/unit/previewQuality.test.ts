import assert from 'node:assert/strict'
import test from 'node:test'
import { blank, type Photo } from '../../src/core/model.ts'
import { FullSizeJobs, directPreview } from '../../src/engine/fullSize.ts'
import { developDefaults } from '../../src/engine/develop/settings.ts'
import { needsDetail, usefulRegion, pointwise, previewPlan } from '../../src/features/editor/previewQuality.ts'
import { visiblePixels } from '../../src/features/editor/pixelWindow.ts'

const fitsPreview = async (...args: Parameters<typeof previewPlan>) => !!await previewPlan(...args)

test('按裁切后物理像素判断是否放大了代理，临界缩放不反复切换', () => {
  const frame = { x: -320, y: -50, w: 1250, h: 860 }
  const pane = { w: 960, h: 720 }
  const ratio = (dpr: number) => visiblePixels(frame, pane, dpr).imageWidth / (3072 * 0.5)
  assert.equal(needsDetail(ratio(1), false), false)
  assert.equal(needsDetail(ratio(1.5), false), true)
  assert.equal(needsDetail(ratio(1.25), true), true)
  assert.equal(needsDetail(ratio(1.25), false), true)
  assert.equal(needsDetail(ratio(1), true), false)
  assert.equal(needsDetail(3200 / 3072, false), true)
  assert.equal(needsDetail(1, false), false)
  assert.equal(needsDetail(1, true), true)
})

test('普通图非整像素裁切保留完整画布，RGB16 使用原有面积采样', () => {
  const photo = { width: 6000, height: 4000, edit: blank() } as Photo
  photo.edit.crop = { x: .05225, y: .1, w: .75, h: .8 }
  const view = { imageWidth: 4500, imageHeight: 3200, x: 636, y: 245, w: 1024, h: 768 }
  assert.equal(usefulRegion(photo, view), undefined)
  assert.ok(usefulRegion(photo, view, true, true))
  photo.edit.crop.x = .1
  assert.ok(usefulRegion(photo, view))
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
  assert.equal(await fitsPreview(standard, device(6.5)), false)
  assert.equal(await fitsPreview(standard, device(12, 20)), false)
  assert.equal(await fitsPreview(high, device(9)), false)
  assert.equal(await fitsPreview(high, device(10)), true)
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

test('视窗调色不因余量增加而触发整图渲染，仍尊重预算上限', async () => {
  const plan = (availableGiB: number, ramGiB = 32, width = 6000, height = 4000) => previewPlan(
    { width, height, edit: blank() },
    { compact: ramGiB < 20, memoryProfile: 'auto', previewMemory: async () => ({ ramGiB, availableGiB }) },
    undefined, 1_500_000,
  )
  assert.equal(await plan(9), 'region')
  assert.equal(await plan(7), 'region')
  assert.equal(await plan(9, 16), 'region')
  assert.equal(await plan(10, 32, 8000, 6000), 'region')
  assert.equal(await plan(11, 32, 8000, 6000), 'region')
  assert.equal(await plan(16, 32, 12000, 8000), false)
  assert.equal(await plan(3), false)
})

test('自适应预算同时计算原片、屏幕区域和系统余量，压力过高或样本无效时不加载', async () => {
  const edit = blank()
  edit.values.exposure = 0.4
  const plan = (availableGiB: number, ramGiB: number, width = 6000, region = 1_500_000) => previewPlan(
    { width, height: 4000, edit },
    { compact: ramGiB < 20, memoryProfile: 'auto', previewMemory: async () => ({ ramGiB, availableGiB }) },
    undefined, region,
  )
  assert.equal(await plan(4, 16, 3000), 'region')
  assert.equal(await plan(4, 16), 'region')
  assert.equal(await plan(3.2, 16), 'region')
  assert.equal(await plan(3.2, 16, 6000, 8_000_000), false)
  assert.equal(await plan(3.2, 16, 3000, 5_000_000), 'region')
  assert.equal(await plan(4, 12, 3000), 'region')
  assert.equal(await plan(3, 32), false)
  assert.equal(await plan(9, 32), 'region')
  assert.equal(await plan(9, 32, 6000, -1), false)
  assert.equal(await plan(9, 32, 6000, 8_000_001), false)
  assert.equal(await plan(NaN, 16), false)
  assert.equal(await plan(9, Infinity), false)
  assert.equal(await plan(8, 6), false)
  edit.develop = { ...developDefaults, neural: 0.3 }
  assert.equal(await plan(7, 32), false)
  assert.equal(await plan(9, 32), 'full')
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

test('16 GiB 自动档保留小代理，按编辑成本、当前余量和显式节省选项决定高清', async () => {
  const photo = { width: 6040, height: 4032, raw: true, edit: blank() } as Photo
  const device = (availableGiB: number, ramGiB = 16) => ({
    compact: true, memoryProfile: 'auto' as const,
    previewMemory: async () => ({ ramGiB, availableGiB }),
  })
  assert.equal(await fitsPreview(photo, device(5)), true)
  assert.equal(await fitsPreview(photo, device(3.8)), true)
  assert.equal(await fitsPreview(photo, device(3)), false)
  assert.equal(await fitsPreview(photo, device(6, 12)), false)
  assert.equal(await fitsPreview(photo, { ...device(10), memoryProfile: 'compact' }), false)
  assert.equal(await fitsPreview(photo, { ...device(10), limitDetail: true }), false)
  const high = { ...photo, width: 8000, height: 6000 }
  assert.equal(await fitsPreview(high, device(12)), false)
  assert.equal(await fitsPreview(high, { ...device(7), compact: false }), true)
  assert.equal(await fitsPreview({ ...high, height: 12000 }, { ...device(14), compact: false }), false)
  photo.edit.values.exposure = 1
  assert.equal(await fitsPreview(photo, device(5), undefined, 2_000_000), true)
  assert.equal(await fitsPreview(photo, device(5)), false)
  photo.edit.values.grain = 1
  assert.equal(await fitsPreview(photo, device(5), undefined, 2_000_000), false)
  assert.equal(await fitsPreview(photo, device(7)), true)
  photo.edit.develop = { ...developDefaults, neural: 0.6 }
  assert.equal(await fitsPreview(photo, device(10)), false)
})

test('局部调色只接受已知逐像素参数，整幅效果及未来新增字段不能漏算', () => {
  const photo = { width: 6040, height: 4032, edit: blank() } as Photo
  const view = { x: 2200, y: 1600, w: 920, h: 710, imageWidth: 6040, imageHeight: 4032 }
  assert.ok(usefulRegion(photo, view))
  photo.edit.manual = ['exposure']
  photo.edit.values.exposure = 1
  assert.deepEqual(usefulRegion(photo, view, false, false, true), { x: 2152, y: 1552, w: 1016, h: 806 })
  assert.equal(usefulRegion(photo, { ...view, x: 0, y: 0, w: 6000, h: 4000 }), undefined)
  const unknown = { ...photo.edit.values, future: 0 }
  assert.ok(!pointwise({ ...photo, edit: { ...photo.edit, values: unknown } }))
  for (const v of ['sharpness', 'grain', 'vignette', 'smooth', 'future'])
    assert.ok(!pointwise({ ...photo, edit: { ...photo.edit, values: { ...photo.edit.values, [v]: 1 } } }))
  for (const part of [
    { mirror: true }, { rotation: 1 }, { future: true }, { crop: { x: 0, y: 0, w: 1, h: 1 } },
    { layers: [{}] }, { develop: developDefaults }, { warps: [{ dx: 0.5 }] }, { semantic: {} },
  ]) assert.ok(!pointwise({ ...photo, edit: { ...photo.edit, ...part } } as Photo))
})

test('人像和导出交叠期间只通知一次繁忙和一次空闲，后台自身的降噪不抢占自己', async () => {
  const jobs = new FullSizeJobs()
  const changes: boolean[] = []
  const stop = jobs.subscribe(() => changes.push(jobs.busy()))
  const preview = new AbortController()
  assert.ok(jobs.reserve(preview))
  await jobs.run(preview.signal, async () => assert.equal(jobs.busy(), false))
  const model = Promise.withResolvers<void>()
  const face = jobs.run(undefined, () => model.promise)
  assert.equal(preview.signal.aborted, true)
  await jobs.run(undefined, async () => assert.equal(jobs.busy(), true))
  assert.equal(jobs.reserve(new AbortController()), false)
  model.resolve()
  await face
  stop()
  assert.deepEqual(changes, [true, false])
})

test('识别抢占自动预览，清理旧帧不会移除新的预约', async () => {
  const jobs = new FullSizeJobs()
  const frame = new AbortController()
  assert.ok(jobs.reserve(frame))
  await jobs.run(undefined, async () => assert.ok(frame.signal.aborted))
  const next = new AbortController()
  assert.ok(jobs.reserve(next))
  frame.abort()
  await jobs.run(undefined, async () => assert.ok(next.signal.aborted))
})

test('PNG16 与相机原片按相同的视区和驻留预算显示 4K', () => {
  const photo = { width: 6144, height: 3904, precisionSource: 'png16', edit: blank() } as Photo
  const view = { x: 1200, y: 700, w: 2756, h: 1902, imageWidth: 6144, imageHeight: 3904 }
  assert.deepEqual(usefulRegion(photo, view, true, false), usefulRegion(photo, view, true, true))
  assert.deepEqual(usefulRegion(photo, view, true, true), { x: 1072, y: 572, w: 3012, h: 2158 })
  const uhd = { ...view, w: 3840, h: 2160 }
  assert.equal(usefulRegion(photo, uhd, true, false), undefined)
  assert.deepEqual(usefulRegion(photo, uhd, true, true), { x: 1072, y: 572, w: 4096, h: 2416 })
})
