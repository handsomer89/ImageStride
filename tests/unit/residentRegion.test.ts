import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { compileFunction } from 'node:vm'
import ts from 'typescript'
import { blank, type Photo } from '../../src/core/model.ts'
import { developDefaults } from '../../src/engine/develop/settings.ts'
import { nativeWindow } from '../../src/engine/nativeWindow.ts'
import { sameEdit } from '../../src/core/equality.ts'
import { gradePlan, prepareGrade, renderCpu } from '../../src/engine/precision/cpu.ts'
import { fromPrecisionSource, type LinearSurface, type PrecisionSource } from '../../src/engine/precision/surface.ts'
import { PreparedPixels } from '../../src/engine/precision/preparedPixels.ts'
import { previewInput } from '../../src/engine/precision/previewInput.ts'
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

test('驻留 50MP 和 96MP RGB16 按物理像素覆盖 4K，优先读取视窗', async () => {
  for (const photo of [raw(), raw(12008, 8008), { ...raw(), raw: false, precisionSource: 'srgb' as const }]) {
    photo.edit.values.exposure = 0.75
    for (const width of [3840, 4096]) {
      const tile = visiblePixels(
        { x: -800, y: -453, w: photo.width / 2, h: photo.height / 2 },
        { w: width / 2, h: 1080 }, 2,
      )
      assert.equal(tile.w, width)
      assert.equal(tile.h, 2160)
      const area = usefulRegion(photo, tile, true)!
      const expected = detailRegion(tile, photo, 2)
      assert.ok(covers({ region: area, sample: 1 }, { region: expected, sample: 1 }))
      const size = area.w * area.h
      assert.ok(size > 8_000_000 && size < photo.width * photo.height / 2)
      assert.equal(await previewPlan(photo, device(), undefined, size), 'region')
      assert.equal(await previewPlan(photo, device(4), undefined, size), false)
      assert.equal(await previewPlan(photo, device(28, 64), undefined, undefined), 'full')
      assert.equal(await previewPlan(photo, device(4), undefined, undefined), false)
    }
    assert.equal(await previewPlan(photo, device(), undefined, 1_024_000), 'region')
  }
})

test('同一读取器可以覆盖全图，选择区域只受图像边界和实际预算限制', async () => {
  const photo = raw(1600, 1000)
  const view = { x: 300, y: 213, w: 320, h: 220, imageWidth: 1600, imageHeight: 1000 }
  const area = usefulRegion(photo, view, true)!
  assert.ok(area.w >= view.w && area.h >= view.h)
  assert.equal(await previewPlan(photo, device(), undefined, area.w * area.h), 'region')
  assert.deepEqual(usefulRegion(photo, { ...view, x: 0, y: 0, w: 1600, h: 1000 }, true),
    { x: 0, y: 0, w: 1600, h: 1000 })
})

test('48 MP 略超工作图分辨率时从驻留原片读取可见区，避免重新合成整图', async () => {
  const photo = raw(8000, 6000)
  const view = visiblePixels({ x: -521, y: -468, w: 3076, h: 2307 }, { w: 1978, h: 1121 }, 1)
  const area = usefulRegion(photo, view, true)!
  const patch = nativeWindow(photo, area)
  const size = patch.w * patch.h
  assert.ok(size > 14_000_000 && size < photo.width * photo.height / 2)
  assert.deepEqual(patch.domain.output, { width: 2234, height: 1377 })
  assert.ok(covers({ region: area, sample: 1 }, { region: detailRegion(view, photo, 2, true), sample: 1 }))
  assert.equal(await previewPlan(photo, device(), undefined, size), 'region')
  assert.equal(await previewPlan(photo, device(3), undefined, size), false)
})

test('大图区域共享已验证的旋转和裁剪，不跳过模型、节省模式、内存及冷启动限制', async () => {
  const photo = raw()
  const allow = (candidate: Photo, area = 2_000_000) => previewPlan(candidate, device(), undefined, area)
  for (const change of [
    { raw: false }, { precisionSource: 'png16' }, { sample: 1 },
    { width: 16385 }, { width: 12800, height: 9000 },
  ]) assert.equal(await allow({ ...photo, ...change } as Photo), false)
  for (const change of [
    { develop: { ...developDefaults, neural: 60 } }, { values: { ...photo.edit.values, grain: 4 } },
  ]) assert.equal(await allow({ ...photo, edit: { ...photo.edit, ...change } } as Photo), false)
  for (const machine of [
    device(4), device(11, 12), device(NaN), undefined,
    { ...device(), compact: true, memoryProfile: 'compact' as const },
    { ...device(), limitDetail: true },
  ]) assert.equal(await previewPlan(photo, machine, undefined, 2_000_000), false)
  for (const n of [0, -1, 0.5, photo.width * photo.height + 1, NaN]) assert.equal(await allow(photo, n), false)
  const cropped = { ...photo, edit: { ...photo.edit, rotation: 1, crop: { x: 0, y: 0, w: 0.9, h: 0.5 } } }
  assert.equal(await allow(cropped, 18_000_000), 'region')
  assert.equal(await previewPlan(cropped, device(4), undefined, 18_000_000), false)
  assert.equal(await allow(photo, 99_999), 'region')
  assert.equal(await allow(raw(6040, 4032), 9_000_000), 'region')
  assert.equal(await previewPlan(raw(6040, 4032), device(3), undefined, 9_000_000), false)
})

for (const kind of ['raw', 'srgb'] as const) test(kind + ' 原寸读取先验证修订，缓存收回后仅获准的请求补读一次', async () => {
  const code = ts.transpileModule(readFileSync(new URL('../../src/engine/precision/input.ts', import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  })
  const api = {} as typeof import('../../src/engine/precision/input.ts')
  const fullSize = new FullSizeJobs()
  let restored: unknown
  const deps = { desktop: device(), sameEdit, previewInput, PreparedPixels, gradePlan, fullSize, rasters: new RasterBudget(),
    loadFile() { return new Blob() }, decodePhoto() { return restored } }
  let revision = 'initial'
  const calls: string[] = []
  const fetch = async (url: string) => {
    calls.push(url)
    if (url.startsWith('/linear/')) {
      assert.equal(url, '/linear/raw')
      const { data, ...frame } = restored as { data: ArrayBuffer }
      return new Response(data, { headers: { 'X-ImageStride-Revision': revision,
        'X-ImageStride-Frame': JSON.stringify(frame) } })
    }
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
    const frame = { width: photo.width, height: photo.height, data: data.buffer }
    const source: PrecisionSource = kind === 'srgb' ? { ...frame, transfer: 'srgb' } : {
      ...frame, transfer: 'linear', stride: photo.width * 6, channels: 3, byteOrder: 'le', format: 'rgb16',
      colorSpace: 'linear-srgb', orientation: 1, blackLevel: 0, whiteLevel: 65535, scale: 1.625,
      variant: { decoder: 'libraw-native', version: 'fixture' },
    }
    const warm = api.rememberSource(photo, source, revision)
    const read = (p: Photo, rect = area, refill = true) =>
      api.openInput(p, controller.signal, { patch: nativeWindow(p, rect), refill, cache: true })
    const first = await read(photo)
    const region = first.source
    assert.equal(region.transfer, source.transfer)
    assert.equal(region.data.byteLength, area.w * area.h * 6)
    assert.deepEqual([...new Uint16Array(region.data, 0, 3)], [1, 257, 65534])
    assert.ok(api.hasResident(photo))
    assert.equal(first.save, undefined, '原始像素已经驻留，不重复缓存')
    assert.equal(first.restore, undefined, '局部读取不能归还完整底片')

    const detail = { ...photo, edit: { ...photo.edit, develop: { ...developDefaults, clarity: 30 } } }
    const next = await api.openInput(detail, controller.signal, { cache: true })
    assert.equal(next.grade, undefined)
    new Uint16Array(next.source.data)[start] = 12345
    next.save!(next.source)
    const changed = { ...detail, edit: { ...detail.edit, values: { ...detail.edit.values, exposure: .32 } } }
    const adjusted = await read(changed)
    assert.equal(adjusted.grade?.values.exposure, .32)
    assert.equal(adjusted.grade?.develop, undefined, '复用底图后不重复应用清晰度')
    const p = nativeWindow(changed, area).input
    const index = ((area.y - p.y) * p.w + area.x - p.x) * 3
    assert.equal(new Uint16Array(adjusted.source.data)[index], 12345, '从适屏校色留下的底图取出高清视窗')
    const shifted = await read(detail, { ...area, x: area.x + 1 })
    assert.equal(new Uint16Array(shifted.source.data)[index - 3], 12345)
    assert.equal(shifted.save, undefined, '取出另一块区域不能替换已有整图')
    const reset = await read(photo)
    assert.equal(reset.grade, undefined)
    assert.equal(new Uint16Array(reset.source.data)[0], 1, '归零后取原始底片的值')
    const local = await read(detail)
    local.save!(local.source)
    assert.ok((await read(changed)).grade)
    assert.equal((await read(changed, { ...area, x: area.x + 1 })).grade, undefined, '部分覆盖不能命中')
    // Exercise a real oriented full-frame result, not a synthetic cache key.
    const edit = { ...blank(), rotation: 1, mirror: true, crop: { x: .123, y: .173, w: .72, h: .78 } }
    Object.assign(edit.values, { smooth: 42, brighten: 27 })
    const pixels = Uint16Array.from({ length: data.length }, (_, i) => 24500 + i * 317)
    const original: LinearSurface = { width: photo.width, height: photo.height, data: pixels,
      transfer: kind === 'srgb' ? 'srgb' : undefined, scale: source.transfer === 'srgb' ? 1 : source.scale }
    const saved = await api.openInput({ ...photo, edit }, controller.signal, { cache: true })
    const { input } = prepareGrade({ input: original, edit })
    saved.save!({ width: input.width, height: input.height, transfer: 'srgb', data: input.data.buffer as ArrayBuffer })
    const target = { ...photo, edit: { ...edit, values: { ...edit.values, exposure: .6, contrast: 12 } } }
    const reference = renderCpu(original, target.edit, 0)
    const view = { x: 86, y: 91, w: 132, h: 221 }
    const patch = nativeWindow(target, view)
    const window = await api.openInput({ ...target, edit: { ...target.edit, crop: patch.crop } },
      controller.signal, { patch, cache: true })
    assert.ok(window.grade)
    assert.equal(window.grade.rotation, 0)
    const tile = renderCpu({ ...fromPrecisionSource(window.source), domain: patch.domain }, window.grade, 0)
    for (let y = 0; y < view.h; y++) {
      const start = 3 * (reference.width * (view.y + y) + view.x)
      assert.deepEqual(tile.data.subarray(y * view.w * 3, (y + 1) * view.w * 3),
        reference.data.subarray(start, start + view.w * 3))
    }
    revision = 'changed'
    await assert.rejects(read(photo), /当前资源不足/)
    assert.equal(api.hasResident(photo), false)
    warm.release()
    for (const [candidate, rect] of [
      [raw(), area], [raw(6040, 4032), { x: 0, y: 0, w: 3840, h: 2160 }],
    ] as const) {
      const trimmed = api.rememberSource(candidate, undefined, revision)
      await assert.rejects(read(candidate, rect, false), /当前资源不足/)
      trimmed.release()
    }
    assert.ok(calls.length && calls.every(path => path === '/linear-revision/raw'))
    const empty = api.rememberSource(photo, undefined, revision)
    restored = source
    const reloaded = (await read(photo)).source
    assert.notEqual(reloaded, region, '重新读取原片时不可复用旧的区域')
    assert.deepEqual(reloaded.data, region.data)
    assert.equal(fromPrecisionSource(reloaded).scale, original.scale)
    assert.equal(calls.filter(path => path === '/linear/raw').length, kind === 'raw' ? 1 : 0)
    assert.ok(api.hasResident(photo))
    const count = calls.length
    assert.deepEqual((await read(photo)).source.data, region.data)
    assert.deepEqual(calls.slice(count), ['/linear-revision/raw'])
    empty.release()
  } finally {
    controller.abort()
  }
})
