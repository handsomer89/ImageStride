import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { compileFunction } from 'node:vm'
import ts from 'typescript'
import { blank, type Photo } from '../../src/core/model.ts'
import { decodeVariant, developDefaults } from '../../src/engine/develop/settings.ts'
import { DetailNoise } from '../../src/engine/precision/detailNoise.ts'
import { needsResidentRegion, previewInput } from '../../src/engine/precision/previewInput.ts'
import { FullSizeJobs } from '../../src/engine/fullSize.ts'
import { RasterBudget } from '../../src/engine/rasterBudget.ts'
import { byteCandidate } from '../../src/engine/byteSourceKind.ts'
import { previewHeadroom } from '../../src/engine/previewMemory.ts'
import { precisionBudget } from '../../src/engine/precision/policy.ts'
import { covers, visiblePixels } from '../../src/features/editor/pixelWindow.ts'
import { detailRegion, previewPlan, usefulRegion } from '../../src/features/editor/previewQuality.ts'

const raw = (width = 10000, height = 5000) => ({
  id: 'raw', width, height, raw: true, precisionSource: 'raw', edit: blank(),
}) as Photo
const device = (availableGiB = 12, ramGiB = 32) => ({
  compact: false, previewMemory: async () => ({ availableGiB, ramGiB }),
})

test('普通图原寸检查绑定工作图版本，回收后允许同版本重读，换源不重试或混用', async () => {
  let revision = 'A', reads = 0, closed = 0, replace = false
  const deps = {
    desktop: device(), rasters: new RasterBudget(), byteCandidate, previewHeadroom, precisionBudget,
    revisionOf: async () => revision,
    loadFile: async () => { reads++; if (replace) revision = 'B'; return new Blob([revision]) },
  }
  const bytes = {} as typeof import('../../src/engine/byteResident.ts')
  const render = {} as typeof import('../../src/engine/render.ts')
  for (const [name, api] of [['byteResident', bytes], ['render', render]] as const) {
    const source = new URL('../../src/engine/' + name + '.ts', import.meta.url)
    const { outputText } = ts.transpileModule(readFileSync(source, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    })
    compileFunction(outputText, ['require', 'exports'])((id: string) => id === './byteResident' ? bytes : deps, api)
  }
  const photo = { id: 'jpeg', width: 64, height: 48, edit: blank() } as Photo
  const { signal } = new AbortController()
  const inspect = () => render.inspectionFile(photo, signal)
  const bitmap = { width: 64, height: 48, close: () => closed++ } as ImageBitmap
  bytes.selectByte(photo)
  bytes.noteBytePreview(photo, {} as HTMLCanvasElement, revision)
  const ticket = await bytes.beginByte(photo, signal)
  assert.ok(ticket && await ticket.retain(bitmap))
  ticket.finish()
  const valid = bytes.inspectionRevision(photo)!
  assert.equal(await inspect(), bitmap)
  revision = 'B'
  await assert.rejects(inspect(), /原片已变化/)
  assert.equal(closed, 1)
  await assert.rejects(inspect(), /原片已变化/)
  assert.equal(reads, 0)
  assert.equal(await valid(signal), false)
  revision = 'A'
  assert.ok(await valid(signal))
  const same = await inspect()
  assert.ok(same instanceof Blob && await same.text() === 'A')
  replace = true
  await assert.rejects(inspect(), /原片已变化/)
  assert.equal(reads, 2)
  // Explicit original reads still use the normal catalog access checks.
  assert.equal(await (await render.originalFile(photo, signal)).text(), 'B')
  revision = 'A'
  bytes.selectByte(photo)
  assert.equal(await valid(signal), false)
})

test('驻留 50MP 和 96MP RAW 按物理像素覆盖 4K，收紧外扩但不缩小视区或自动补整图', async () => {
  for (const photo of [raw(), raw(12008, 8008)]) {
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
      assert.ok(size > 8_000_000 && size <= 10_000_000)
      assert.equal(await previewPlan(photo, device(), undefined, size, true), 'region')
      assert.equal(await previewPlan(photo, device(), undefined, size, false), false)
      assert.equal(await previewPlan(photo, device(), undefined, undefined, true), false)
    }
    assert.equal(await previewPlan(photo, device(), undefined, 1_024_000, true), 'region')
    assert.equal(await previewPlan(photo, device(), undefined, 1_024_000, false), false)
  }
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
  for (const n of [0, 99_999, 10_000_001, NaN]) assert.equal(await allow(photo, n), false)
  assert.equal(await allow(raw(6040, 4032), 9_000_000), 'region')
  assert.equal(await previewPlan(raw(6040, 4032), device(), undefined, 9_000_000), false)
})

test('排队后只复制驻留 RAW 的 RGB16 选区，修订更改或内存回收不触发全图解码', async () => {
  const code = ts.transpileModule(readFileSync(new URL('../../src/engine/precision/input.ts', import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  })
  const api = {} as typeof import('../../src/engine/precision/input.ts')
  const fullSize = new FullSizeJobs()
  const deps = { decodeVariant, previewInput, needsResidentRegion, DetailNoise, fullSize, rasters: new RasterBudget() }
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
    const photo = raw(640, 480)
    const data = new Uint16Array(photo.width * photo.height * 3)
    const area = { x: 67, y: 32, w: 352, h: 320 }
    const start = (area.y * photo.width + area.x) * 3
    data.set([1, 257, 65534], start)
    const source = { width: photo.width, height: photo.height, data: data.buffer, stride: photo.width * 6 }
    const warm = api.rememberRaw(photo, source as import('../../src/engine/rawLinear.ts').RawLinearFrame, revision)
    const read = (photo: Photo, rect = area) => api.openInput(photo, controller.signal, { area: rect, refill: true })
    const region = (await read(photo)).source
    assert.ok(!(region instanceof Blob))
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
      const trimmed = api.rememberRaw(candidate, undefined, revision)
      await assert.rejects(read(candidate, rect), /当前资源不足/)
      trimmed.release()
    }
    assert.ok(calls.every(path => path === '/linear-revision/raw'))
  } finally {
    controller.abort()
  }
})
