import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { compileFunction } from 'node:vm'
import ts from 'typescript'
import { blank, type Photo } from '../../src/core/model.ts'
import { decodeVariant, developDefaults } from '../../src/engine/develop/settings.ts'
import { DetailNoise } from '../../src/engine/precision/detailNoise.ts'
import { needsResidentRegion, previewInput, residentRegion } from '../../src/engine/precision/previewInput.ts'
import { FullSizeJobs } from '../../src/engine/fullSize.ts'
import { RasterBudget } from '../../src/engine/rasterBudget.ts'
import { covers, visiblePixels } from '../../src/features/editor/pixelWindow.ts'
import { detailRegion, previewPlan, usefulRegion } from '../../src/features/editor/previewQuality.ts'

const raw = (width = 10000, height = 5000) => ({
  id: 'raw', width, height, raw: true, precisionSource: 'raw', edit: blank(),
}) as Photo
const device = (availableGiB = 12, ramGiB = 32) => ({
  compact: false, previewMemory: async () => ({ availableGiB, ramGiB }),
})

test('驻留 50MP 和 96MP RGB16 按物理像素覆盖 4K，不缩小视区或自动补整图', async () => {
  for (const photo of [raw(), raw(12008, 8008), { ...raw(), raw: false, precisionSource: 'srgb' as const }]) {
    photo.edit.values.exposure = 0.75
    for (const width of [3840, 4096]) {
      const tile = visiblePixels(
        { x: -800, y: -453, w: photo.width / 2, h: photo.height / 2 },
        { w: width / 2, h: 1080 }, 2,
      )
      assert.equal(tile.w, width)
      assert.equal(tile.h, 2160)
      assert.equal(usefulRegion(photo, tile, true, false), undefined)
      const area = usefulRegion(photo, tile, true, true)!
      const expected = detailRegion(tile, photo, 2)
      assert.ok(covers({ region: area, sample: 1 }, { region: expected, sample: 1 }))
      const size = area.w * area.h
      assert.ok(size > 8_000_000 && size <= residentRegion)
      assert.equal(await previewPlan(photo, device(), undefined, size, true), 'region')
      assert.equal(await previewPlan(photo, device(), undefined, size, false), false)
      assert.equal(await previewPlan(photo, device(), undefined, undefined, true), false)
    }
    assert.equal(await previewPlan(photo, device(), undefined, 1_024_000, true), 'region')
    assert.equal(await previewPlan(photo, device(), undefined, 1_024_000, false), false)
  }
})

test('小照片与大照片按同一视野占比选择原寸区域', async () => {
  const photo = raw(1600, 1000)
  const view = { x: 300, y: 213, w: 320, h: 220, imageWidth: 1600, imageHeight: 1000 }
  const area = usefulRegion(photo, view, true, true)!
  assert.ok(area.w >= view.w && area.h >= view.h)
  assert.equal(await previewPlan(photo, device(), undefined, area.w * area.h, true), 'region')
  assert.equal(usefulRegion(photo, { ...view, x: 0, y: 0, w: 1600, h: 1000 }, true, true), undefined)
})

test('48 MP 略超工作图分辨率时从驻留原片读取可见区，避免重新合成整图', async () => {
  const photo = raw(8000, 6000)
  const view = visiblePixels({ x: -521, y: -468, w: 3076, h: 2307 }, { w: 1978, h: 1121 }, 1)
  const area = usefulRegion(photo, view, true, true)!
  const size = area.w * area.h
  assert.ok(size > 14_000_000 && size <= 16_000_000)
  assert.ok(covers({ region: area, sample: 1 }, { region: detailRegion(view, photo, 2), sample: 1 }))
  assert.equal(await previewPlan(photo, device(), undefined, size, true), 'region')
  assert.equal(await previewPlan(photo, device(3), undefined, size, true), false)
  assert.equal(usefulRegion(photo, view, true, false), undefined)
})

test('大图区域不放宽模型、几何、节省模式、内存及冷启动限制', async () => {
  const photo = raw()
  const allow = (candidate: Photo, area = 2_000_000) => previewPlan(candidate, device(), undefined, area, true)
  for (const change of [
    { raw: false }, { precisionSource: 'png16' }, { transparent: true }, { sample: 1 },
    { width: 16385 }, { width: 12800, height: 9000 },
  ]) assert.equal(await allow({ ...photo, ...change } as Photo), false)
  for (const change of [
    { develop: { ...developDefaults, neural: 60 } }, { rotation: 1 },
    { crop: { x: 0, y: 0, w: 0.9, h: 0.5 } }, { values: { ...photo.edit.values, grain: 4 } },
  ]) assert.equal(await allow({ ...photo, edit: { ...photo.edit, ...change } } as Photo), false)
  for (const machine of [
    device(4), device(11, 12), device(NaN), undefined,
    { ...device(), compact: true, memoryProfile: 'compact' as const },
    { ...device(), limitDetail: true },
  ]) assert.equal(await previewPlan(photo, machine, undefined, 2_000_000, true), false)
  for (const n of [0, -1, 0.5, residentRegion + 1, NaN]) assert.equal(await allow(photo, n), false)
  assert.equal(await allow(photo, 99_999), 'region')
  assert.equal(await allow(raw(6040, 4032), 9_000_000), 'region')
  assert.equal(await previewPlan(raw(6040, 4032), device(), undefined, 9_000_000), false)
})

for (const kind of ['raw', 'srgb'] as const) test(kind + ' 只复制驻留 RGB16 选区，修订更改或内存回收不触发整图解码', async () => {
  const code = ts.transpileModule(readFileSync(new URL('../../src/engine/precision/input.ts', import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  })
  const api = {} as typeof import('../../src/engine/precision/input.ts')
  const fullSize = new FullSizeJobs()
  const deps = { desktop: device(), decodeVariant, previewInput, needsResidentRegion, DetailNoise, fullSize, rasters: new RasterBudget() }
  let revision = 'initial'
  const calls: string[] = []
  const fetch = async (url: string) => {
    calls.push(url)
    return new Response(revision)
  }
  compileFunction(code.outputText, ['require', 'exports', 'fetch'])(() => deps, api, fetch)
  const controller = new AbortController()
  assert.ok(fullSize.reserve(controller))
  try {
    // A small source exercises the same copy loop without allocating 50 MP.
    const photo = { ...raw(640, 480), raw: kind === 'raw', precisionSource: kind }
    const data = new Uint16Array(photo.width * photo.height * 3)
    const area = { x: 67, y: 32, w: 352, h: 320 }
    const start = (area.y * photo.width + area.x) * 3
    data.set([1, 257, 65534], start)
    const source = { width: photo.width, height: photo.height, data: data.buffer, transfer: kind === 'srgb' ? 'srgb' : 'linear', stride: photo.width * 6 }
    const warm = api.rememberSource(photo, source as import('../../src/engine/precision/surface.ts').PrecisionSource, revision)
    const read = (photo: Photo, rect = area) => api.openInput(photo, controller.signal, { area: rect, refill: true })
    const region = (await read(photo)).source
    assert.equal(region.transfer, source.transfer)
    assert.equal(region.data.byteLength, area.w * area.h * 6)
    assert.deepEqual([...new Uint16Array(region.data, 0, 3)], [1, 257, 65534])
    assert.ok(api.hasResident(photo))
    revision = 'changed'
    await assert.rejects(read(photo), /当前资源不足/)
    assert.equal(api.hasResident(photo), false)
    warm.release()
    for (const [candidate, rect] of [
      [raw(), area], [raw(6040, 4032), { x: 0, y: 0, w: 3840, h: 2160 }],
    ] as const) {
      const trimmed = api.rememberSource(candidate, undefined, revision)
      await assert.rejects(read(candidate, rect), /当前资源不足/)
      trimmed.release()
    }
    assert.ok(calls.length && calls.every(path => path === '/linear-revision/raw'))
  } finally {
    controller.abort()
  }
})
