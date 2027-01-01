import test from 'node:test'
import assert from 'node:assert/strict'
import { blank, type Photo, type Preset } from '../../src/core/model.ts'
import { emptyShelf, recommended } from '../../src/core/presets/library.ts'
import { backgroundDefaults } from '../../src/engine/masks/backdrop.ts'
import { classicDetail, supportsDetail } from '../../src/engine/masks/detail.ts'
import { pack } from '../../src/engine/masks/raster.ts'
import { developDefaults } from '../../src/engine/develop/settings.ts'
import {
  exportDetail,
  exportFrame,
  exportLooks,
  exportNeural,
  keepsAlpha,
  lookSize,
  outputDetail,
  outputDimensions,
  type ExportLook,
} from '../../src/features/export/exportLook.ts'
import {
  OutputEncoder,
  outputKey,
  type OutputLook,
  type OutputRequest,
  type RenderPhoto,
} from '../../src/features/export/encodeOutput.ts'

function frame(): Photo {
  return {
    id: 'a',
    name: 'a.png',
    thumb: '',
    width: 48,
    height: 24,
    exported: false,
    edit: blank(),
  }
}
function look(properties: Partial<Preset>, protect = true): ExportLook {
  return { id: 'm/0/试片', preset: { name: '试片', values: {}, ...properties }, protect }
}

test('导出修图预设只列出本地文件夹及同名款，已删模板不再出现', () => {
  const name = recommended[0].preset.name
  const presets = [
    { name, values: { temp: 18 } },
    { name, values: { temp: 0 } },
  ]
  const shelf = emptyShelf()
  shelf.folders = ['婚礼']
  shelf.placement['m/0/' + name] = '婚礼'
  const groups = exportLooks(presets, shelf)
  const items = groups.flatMap((g) => g.items)
  assert.equal(groups[0].label, '婚礼')
  assert.equal(items[0].preset, presets[1])
  assert.equal(items[1].preset, presets[0])
  assert.equal(new Set(items.map((item) => item.id)).size, presets.length)
  assert.deepEqual(exportLooks([], shelf), [])
  presets.splice(0, 2)
  assert.equal(items[0].preset.values.temp, 0)
  assert.equal(items[1].preset.values.temp, 18)
})

test('导出前按手调和同步来源判断透明背景，绝不解除已有 PNG 保护', () => {
  const image = frame()
  const alpha = look({ background: { ...backgroundDefaults, quality: 'semantic', mode: 'transparent' } })
  assert.equal(keepsAlpha(image), false)
  assert.equal(keepsAlpha(image, alpha), true)
  image.edit.background = {
    ...backgroundDefaults,
    quality: 'matte',
    matte: pack(1, 1, 1, new Uint8Array([255])),
  }
  assert.equal(keepsAlpha(image, alpha), false)
  assert.equal(keepsAlpha(image, { ...alpha, protect: false }), true)
  image.edit.syncedEffects = ['background']
  assert.equal(keepsAlpha(image, alpha), true)
  const paint = look({ background: { ...backgroundDefaults, quality: 'semantic' } }, false)
  image.edit.background.mode = 'transparent'
  assert.equal(keepsAlpha(image, paint), true)
  const original = { ...frame(), transparent: true }
  assert.equal(keepsAlpha(original, paint), false, '旧照片元数据不能锁定整批格式')
})

test('导出前的超清与降噪预估沿用手调保护，具体导出方案优先于推荐尺寸', () => {
  const image = frame()
  image.edit.detail = classicDetail
  image.edit.develop = { ...developDefaults, neural: 30, model: 'denoise' }
  const profile = look({
    detail: { model: 'quick', strength: 51 },
    develop: { ...developDefaults, neural: 35, model: 'drunet' },
  })
  const initial = structuredClone(image)
  assert.equal(exportDetail(image, profile), classicDetail)
  assert.equal(exportNeural(image, profile), 'denoise')
  assert.equal(exportDetail(image, { ...profile, protect: false }), profile.preset.detail)
  assert.equal(exportNeural(image, { ...profile, protect: false }), 'drunet')
  assert.equal(exportNeural(image, look({ develop: developDefaults }, false)), undefined)
  assert.deepEqual(image, initial)
  image.edit.syncedEffects = ['detail', 'develop']
  assert.equal(exportDetail(image, profile), profile.preset.detail)
  assert.equal(exportNeural(image, profile), 'drunet')
  assert.equal(lookSize('full', false, true, profile), 'saved')
  assert.equal(lookSize('full', false, false, profile), 'full')
  assert.equal(lookSize('edge', true, true, profile), 'edge')
  assert.equal(lookSize('full', true, true, profile), 'full')
  assert.equal(lookSize('saved', true, false, profile), 'full')
  assert.equal(lookSize('full', false, true), 'full')
})

test('放大方式只选择一个来源，原尺寸与限制长边覆盖逐张及临时预设的超清', () => {
  const photo = frame()
  photo.edit.detail = classicDetail
  const preset = look({ detail: { model: 'quick', strength: 52 } }, false)
  const ai = { model: 'detail', strength: 66, regions: { face: 38, body: 60, background: 27 } } as const
  const before = structuredClone(photo)
  assert.equal(outputDetail('saved', frame(), undefined, ai), undefined)
  assert.equal(outputDetail('saved', photo, undefined, ai), classicDetail)
  assert.equal(outputDetail('saved', photo, preset, ai), preset.preset.detail)
  assert.equal(outputDetail('classic', photo, preset, ai), classicDetail)
  assert.equal(outputDetail('detail', photo, preset, ai), ai)
  for (const mode of ['saved', 'classic', 'detail'] as const) {
    const detail = outputDetail(mode, photo, preset, ai)
    assert.deepEqual(outputDimensions(photo, 0, detail), { width: 96, height: 48 })
  }
  for (const mode of ['full', 'edge'] as const) {
    assert.equal(outputDetail(mode, photo, preset, ai), undefined)
  }
  assert.deepEqual(photo, before)
})

test('放大按旋转裁剪后的整数像素判断上限，长边只缩小且短边至少一像素', () => {
  const input = { ...frame(), width: 6000, height: 4000 }
  input.edit.rotation = 1
  input.edit.crop = { x: 0, y: 0, w: 0.512, h: 4096 / 6000 }
  const cropped = exportFrame(input)
  assert.equal(supportsDetail(input.width, input.height), false)
  assert.equal(supportsDetail(cropped.width, cropped.height), true)
  assert.equal(supportsDetail(cropped.width + 1, cropped.height), false)
  assert.equal(supportsDetail(5120, 128), true)
  assert.equal(supportsDetail(5121, 128), false)
  assert.deepEqual(outputDimensions(cropped, 0, classicDetail), { width: 4096, height: 8192 })
  assert.deepEqual(outputDimensions(cropped, 65535), { width: 2048, height: 4096 })
  assert.deepEqual(outputDimensions(cropped, 201), { width: 101, height: 201 })
  assert.deepEqual(outputDimensions(cropped, 1), { width: 1, height: 1 })
})

test('导出预检保留被跳过的 RAW 专属配方下原有的 AI 降噪模型', () => {
  const image = frame()
  image.edit.develop = { ...developDefaults, neural: 75, model: 'drunet' }
  const tone = { kind: 'portrait', amount: 80 } as const
  const rawOnly = look({ develop: { ...developDefaults, profile: tone, recover: true } }, false)
  const fbdd = look({ develop: { ...developDefaults, fbdd: 1 } }, false)
  const mixed = look({ develop: { ...developDefaults, profile: tone, blotches: 44 } }, false)
  const old = structuredClone(image)
  assert.equal(exportNeural(image, rawOnly), 'drunet')
  assert.equal(exportNeural(image, fbdd), 'drunet')
  assert.equal(exportNeural(image, mixed), undefined)
  assert.equal(exportNeural({ ...image, raw: true }, rawOnly), undefined)
  assert.equal(exportNeural({ ...image, raw: true, camera: { bayer: false } }, fbdd), 'drunet')
  assert.equal(exportNeural({ ...image, raw: true, camera: { bayer: true } }, fbdd), undefined)
  assert.equal(exportNeural({ ...image, raw: true }, { ...rawOnly, protect: true }), 'drunet')
  assert.deepEqual(image, old)
  assert.equal(rawOnly.preset.develop?.profile, tone)
  assert.equal(rawOnly.preset.develop?.recover, true)
})

const signal = new AbortController().signal
const noop = () => {}
function setup() {
  const encoder = new OutputEncoder(async () => assert.fail('旧照片应保留原有成片'))
  const photo = frame()
  const stats = { analyses: 0, renders: 0, encodes: 0 }
  const decoded = {} as HTMLCanvasElement
  const look: OutputLook = {
    key: '提亮 / 保护',
    async prepare(original, _signal, report) {
      stats.analyses++
      report('定位衣物')
      const edit = { ...original.edit, values: { ...original.edit.values, exposure: 0.45 } }
      return { photo: { ...original, edit }, decoded, warnings: ['未识别到衣物'] }
    },
  }
  const request: OutputRequest = {
    photo,
    maxEdge: 0,
    format: 'image/jpeg',
    quality: 95,
    jpegLimit: { value: 1, unit: 'MiB' },
    look,
  }
  const render: RenderPhoto = async (prepared, _edge, _detail, _noise, input) => {
    stats.renders++
    if (input) {
      assert.equal(decoded, input)
      assert.notEqual(prepared, photo)
      assert.equal(prepared.edit.values.exposure, 0.45)
    } else assert.equal(prepared.edit.values.exposure, 0)
    return {
      width: photo.width,
      height: photo.height,
      toBlob(done: BlobCallback, format: string) {
        stats.encodes++
        done(new Blob([String(stats.encodes)], { type: format }))
      },
    } as HTMLCanvasElement
  }
  const run = (request: OutputRequest, trial = true) => encoder.prepare(request, render, signal, noop, trial)
  return { encoder, render, run, request, stats, look }
}

test('同次试算、改质量和正式导出复用识别及原画布，保留跳过项与交付字节', async () => {
  const { request, run, encoder, stats } = setup()
  const before = structuredClone(request.photo)
  const first = await run(request)
  assert.deepEqual(first.warnings, ['未识别到衣物'])
  const lower = { ...request, quality: 80 }
  const proof = await run(lower)
  assert.deepEqual(proof.warnings, first.warnings)
  assert.notEqual(proof.blob, first.blob)
  encoder.beginBatch([lower])
  assert.equal(await run(lower, false), proof)
  assert.deepEqual(stats, { analyses: 1, renders: 1, encodes: 2 })
  assert.deepEqual(request.photo, before)
})

test('普通 JPEG 与透明 PNG 成片预览共用同一画布，导出准确复用 PNG 字节', async () => {
  const { request, run, encoder, stats } = setup()
  const ordinary = { ...request, jpegLimit: undefined }
  const jpeg = await run(ordinary)
  assert.equal(jpeg.quality, undefined)
  assert.equal(jpeg.blob.type, 'image/jpeg')
  const png = { ...ordinary, format: 'image/png' as const }
  const preview = await run(png)
  assert.equal(preview.blob.type, 'image/png')
  assert.notEqual(preview.blob, jpeg.blob)
  assert.deepEqual(preview.warnings, jpeg.warnings)
  encoder.beginBatch([png])
  assert.equal(await run(png, false), preview)
  assert.deepEqual(stats, { analyses: 1, renders: 1, encodes: 2 })
})

test('改预设、手调保护、模型就绪状态或退出临时套用都要使原试算失效', async () => {
  const { request, run, look, stats } = setup()
  let previous = await run(request)
  for (const key of ['提亮 / 覆盖', '清透 / 保护', '清透 / 保护 / 已安装']) {
    const next = { ...request, look: { ...look, key } }
    assert.notEqual(outputKey(next), outputKey(request))
    const proof = await run(next)
    assert.notEqual(proof.blob, previous.blob)
    previous = proof
  }
  const plain = await run({ ...request, look: undefined })
  assert.equal(plain.warnings, undefined)
  assert.deepEqual(stats, { analyses: 4, renders: 5, encodes: 5 })
})

test('未命中试算的其他照片逐张运算，取消识别后不会进入渲染或编码', async () => {
  const { request, run, encoder, look, stats, render } = setup()
  const other = { ...request, photo: { ...request.photo, id: 'b' } }
  const proof = await run(request)
  encoder.beginBatch([other, request])
  assert.deepEqual(stats, { analyses: 1, renders: 1, encodes: 1 })
  assert.notEqual((await run(other, false)).blob, proof.blob)
  assert.equal((await run(request, false)).blob, proof.blob)
  const stop = new AbortController()
  const cancelled = {
    ...request,
    look: {
      ...look,
      async prepare(photo: Photo) {
        stop.abort()
        return { photo }
      },
    },
  }
  await assert.rejects(encoder.prepare(cancelled, render, stop.signal, noop), { name: 'AbortError' })
  assert.deepEqual(stats, { analyses: 2, renders: 2, encodes: 2 })
})
