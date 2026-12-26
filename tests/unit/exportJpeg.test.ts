import test from 'node:test'
import assert from 'node:assert/strict'
import type { Photo } from '../../src/core/model'
import {
  fitJpeg,
  JpegSizeError,
  limitBytes,
  maxAttempts,
  readLimit,
  type JpegLimit,
} from '../../src/features/export/jpegLimit.ts'
import {
  OutputEncoder,
  outputKey,
  type OutputRequest,
  type RenderPhoto,
} from '../../src/features/export/encodeOutput.ts'
import { settingsForExport, defaultSettings, readExports } from '../../src/features/export/exportPresets.ts'

const signal = new AbortController().signal
const bytes = (n: number): JpegLimit => ({ value: n / 1024, unit: 'KiB' })
const blob = (n: number, type = 'image/jpeg') => new Blob([new Uint8Array(n)], { type })
const noop = () => {}

test('JPEG 上限按实际字节向下取整，支持 KiB、MiB 和小数', () => {
  assert.equal(limitBytes({ value: 1.25, unit: 'MiB' }), 1310720)
  assert.equal(limitBytes({ value: 1.1, unit: 'KiB' }), 1126)
  assert.equal(limitBytes({ value: 0.000001, unit: 'MiB' }), 1)
  assert.equal(limitBytes({ value: 1, unit: 'MiB' }), limitBytes({ value: 1024, unit: 'KiB' }))
  for (const invalid of [
    null,
    false,
    {},
    { value: 1, unit: 'MB' },
    { value: '100', unit: 'KiB' },
    ...[0, -1, 0.0000001, NaN, Infinity, 1e20].map((value) => ({ value, unit: 'MiB' })),
  ]) {
    assert.equal(readLimit(invalid), undefined)
    assert.equal(settingsForExport({ ...defaultSettings, jpegLimit: invalid }), undefined)
  }
})

test('旧方案兼容，JPEG 方案和上次参数能复用，透明 PNG 不带限制', () => {
  const settings = { ...defaultSettings, jpegLimit: { value: 0.75, unit: 'MiB' } }
  const presets = [
    { name: '网页交付', settings },
    { name: '旧版', settings: defaultSettings },
  ]
  const library = readExports(JSON.stringify({ last: settings, presets }))
  assert.deepEqual(library, { last: settings, presets })
  assert.deepEqual(settingsForExport({ ...settings, format: 'image/png' }), {
    ...defaultSettings,
    format: 'image/png',
  })
  assert.deepEqual(
    settingsForExport({ ...settings, jpegLimit: { ...settings.jpegLimit, folder: 'temp' } }),
    settings,
  )
})

test('单调编码时全质量范围可找到边界，任何一张不重复探测且最多 11 次', async () => {
  assert.equal(maxAttempts, 11)
  for (let ceiling = 1; ceiling <= 100; ceiling++) {
    for (const threshold of [1, Math.ceil(ceiling / 2), ceiling - 1 || 1, ceiling, ceiling + 1]) {
      const calls: number[] = []
      const result = await fitJpeg(ceiling, bytes(threshold), signal, async (quality, attempt) => {
        calls.push(quality)
        assert.equal(calls.length, attempt)
        assert.ok(quality >= 1 && quality <= ceiling)
        return blob(quality)
      })
      assert.equal(result.quality, Math.min(ceiling, threshold))
      assert.ok(result.blob.size <= threshold)
      assert.ok(calls.length <= maxAttempts)
      assert.equal(new Set(calls).size, calls.length)
      if (threshold >= ceiling) assert.equal(calls.length, 1)
    }
  }
})

test('非单调 JPEG 在边界附近出现更高可用档，始终按真实字节数判定', async () => {
  const result = await fitJpeg(90, bytes(450), signal, async (q) => blob(q === 48 ? 449 : q * 10))
  assert.deepEqual([result.quality, result.blob.size], [48, 449])
  const rare = await fitJpeg(100, bytes(3), signal, async (q) => blob(q === 2 ? 3 : 10))
  assert.equal(rare.quality, 2)
  let calls = 0
  await assert.rejects(
    fitJpeg(100, bytes(3), signal, async (q) => {
      calls++
      return blob(3 + q)
    }),
    (error) => error instanceof JpegSizeError && /最小为 4 字节/.test(error.message),
  )
  assert.ok(calls <= maxAttempts)
})

test('编码器异常、过小目标、损坏数据不会被当作成功', async () => {
  for (const ceiling of [0, 1.5, 101]) {
    await assert.rejects(
      fitJpeg(ceiling, bytes(2048), signal, async () => blob(1024)),
      /无效/,
    )
  }
  await assert.rejects(
    fitJpeg(50, bytes(0), signal, async () => blob(10)),
    /无效/,
  )
  for (const bad of [blob(0), blob(10, 'image/png')])
    await assert.rejects(
      fitJpeg(95, bytes(100), signal, async () => bad),
      /编码失败/,
    )
  await assert.rejects(
    fitJpeg(55, bytes(100), signal, async () => {
      throw Error('编码终止')
    }),
    /编码终止/,
  )
})

function setup() {
  const codec = new OutputEncoder()
  const attempts: number[] = []
  const renders: string[] = []
  const request: OutputRequest = {
    photo: { id: 'a', edit: {} } as Photo,
    maxEdge: 0,
    format: 'image/jpeg',
    jpegLimit: bytes(820),
    quality: 95,
  }
  const render: RenderPhoto = async (photo, edge, detail) => {
    renders.push(photo.id)
    const width = edge || (detail ? 800 : 400)
    return {
      width,
      height: width / 2,
      toBlob(callback: BlobCallback, format: string, quality: number) {
        const q = Math.round(quality * 100)
        attempts.push(q)
        queueMicrotask(() => callback(blob(q * 10, format)))
      },
    } as HTMLCanvasElement
  }
  const run = (spec: OutputRequest, trial = true) => codec.prepare(spec, render, signal, noop, trial)
  return { request, codec, run, render, attempts, renders }
}

test('试算、调大小与调质量复用同一张渲染，调尺寸和超清触发新渲染', async () => {
  const { request, run, attempts, renders } = setup()
  const file = await run(request)
  assert.deepEqual([file.width, file.height, file.quality], [400, 200, 82])
  const count = attempts.length
  assert.equal(await run(request), file)
  assert.equal(attempts.length, count)
  const smaller = { ...request, jpegLimit: bytes(720) }
  assert.notEqual(outputKey(request), outputKey(smaller))
  assert.equal((await run(smaller)).quality, 72)
  assert.equal((await run({ ...request, quality: 40 })).quality, 40)
  assert.equal(renders.length, 1)
  assert.equal((await run({ ...request, maxEdge: 240 })).width, 240)
  assert.equal((await run({ ...request, detail: { model: 'bicubic', strength: 0 } })).width, 800)
  await run({ ...request, detail: { model: 'quick', strength: 65 } })
  assert.equal(renders.length, 4)
})

test('实际交付复用本批任意一张已试算的原始 Blob，另一照片无法取到此缓存', async () => {
  const { request, codec, run, attempts, renders } = setup()
  const file = await run(request)
  const other = { ...request, photo: { ...request.photo, id: 'b' } }
  codec.beginBatch([other, request])
  const first = await run(other, false)
  const count = attempts.length
  const second = await run(request, false)
  assert.notEqual(first.blob, file.blob)
  assert.equal(second.blob, file.blob)
  assert.equal(attempts.length, count)
  assert.deepEqual(renders, ['a', 'b'])
  await run(request, false)
  assert.deepEqual(renders, ['a', 'b', 'a'])
})

test('同名照片的新编辑、试算后调参和 PNG 切换不会写出旧 JPEG', async () => {
  const { request, codec, run, renders, attempts } = setup()
  const proof = await run(request)
  const smaller = { ...request, jpegLimit: bytes(500) }
  codec.beginBatch([smaller])
  const result = await run(smaller, false)
  assert.equal(result.blob.size, 500)
  assert.notEqual(result.blob, proof.blob)
  assert.equal(renders.length, 1)
  await run(request)
  await run({ ...request, photo: { ...request.photo } })
  assert.equal(renders.length, 3)
  const before = attempts.length
  const png = await run({ ...request, format: 'image/png', jpegLimit: bytes(1) }, false)
  assert.equal(png.blob.type, 'image/png')
  assert.equal(png.quality, undefined)
  assert.equal(attempts.length, before + 1)
})

test('试算超限后原参数正式导出也会失败，放宽目标才能交付', async () => {
  const { request, codec, run, attempts, renders } = setup()
  const tooSmall = { ...request, jpegLimit: bytes(1) }
  await assert.rejects(run(tooSmall), JpegSizeError)
  const count = attempts.length
  codec.beginBatch([tooSmall])
  await assert.rejects(run(tooSmall, false), JpegSizeError)
  assert.equal(count, attempts.length)
  assert.equal(renders.length, 1)
  assert.equal((await run(request, false)).quality, 82)
})

test('取消后不再编码、不可交付，已取消请求也不会命中试算缓存', async () => {
  const { request, render, codec, attempts, renders, run } = setup()
  const controller = new AbortController()
  const pending = codec.prepare(
    request,
    render,
    controller.signal,
    () => {
      queueMicrotask(() => controller.abort())
    },
    true,
  )
  await assert.rejects(pending, { name: 'AbortError' })
  assert.equal(attempts.length, 1)
  codec.clear()
  const file = await run(request)
  assert.equal(file.quality, 82)
  await assert.rejects(codec.prepare(request, render, controller.signal, noop), { name: 'AbortError' })
  assert.equal(renders.length, 2)
})
