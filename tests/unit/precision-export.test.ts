import assert from 'node:assert/strict'
import { test } from 'node:test'
import { crc32, deflateSync } from 'node:zlib'
import { blank, type Photo } from '../../src/core/model.ts'
import { developDefaults } from '../../src/engine/develop/settings.ts'
import { JpegSizeError } from '../../src/features/export/jpegLimit.ts'
import { readPng16 } from '../../src/engine/precision/png.ts'
import { encodeRgb16, outputSrgbIcc } from '../../src/engine/precision/encode.ts'
import { OutputEncoder, outputKey, type OutputRequest, type RenderPhoto } from '../../src/features/export/encodeOutput.ts'
import { defaultSettings, planFiles, readExports } from '../../src/features/export/exportPresets.ts'
import { translate } from '../../src/i18n/index.ts'

function chunk(tag: string, data: Buffer) {
  const bytes = Buffer.alloc(data.length + 12)
  bytes.writeUInt32BE(data.length, 0)
  bytes.write(tag, 4)
  data.copy(bytes, 8)
  bytes.writeUInt32BE(crc32(bytes.subarray(4, -4)), bytes.length - 4)
  return bytes
}

// Hand-encoded 2x5 RGB16 data with all five PNG filter types. Independent of
// our Sub encoder, with a split zlib stream and colors spanning the 8-bit bins.
function png(extra: Buffer[] = [], modify?: (bytes: Buffer) => void) {
  const image = Buffer.alloc(65)
  const row = Buffer.from([0, 1, 0, 2, 0, 3, 255, 253, 255, 254, 255, 255])
  for (let y = 0; y < 5; y++) {
    const start = y * 13
    image[start] = y
    for (let i = 0; i < 12; i++) {
      const left = i < 6 ? 0 : row[i - 6]
      const up = y ? row[i] : 0
      const predictor = [0, left, up, (left + up) >> 1, up][y]
      image[start + i + 1] = row[i] - predictor
    }
  }
  modify?.(image)
  const header = Buffer.alloc(13)
  header.writeUInt32BE(2)
  header.writeUInt32BE(5, 4)
  header.set([16, 2], 8)
  const zipped = deflateSync(image)
  return new Blob([
    Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header), ...extra,
    chunk('IDAT', zipped.subarray(0, 4)), chunk('IDAT', zipped.subarray(4)), chunk('IEND', Buffer.alloc(0)),
  ])
}

test('non-interlaced PNG16 handles all filters, consecutive IDAT and the embedded sRGB profile', async () => {
  const data = Uint16Array.from({ length: 30 }, (_, i) => [1, 2, 3, 65533, 65534, 65535][i % 6])
  for (const image of [png(), png([chunk('sRGB', Buffer.of(1))]), await encodeRgb16({ width: 2, height: 5, data }, 'png')]) {
    const input = await readPng16(image, 2, 5)
    assert.equal(input.transfer, 'srgb')
    assert.deepEqual(input.data, data)
  }
})

test('PNG16 checks a large IDAT and headers or CRCs split across read windows', async () => {
  const width = 1024, height = 700
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width)
  header.writeUInt32BE(height, 4)
  header.set([16, 2], 8)
  const start = new Blob([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header)])
  const end = chunk('IEND', Buffer.alloc(0))
  const pixels = Buffer.alloc((width * 6 + 1) * height)
  pixels.writeUInt16BE(0x1234, pixels.length - 2)
  const stream = deflateSync(pixels, { level: 0 })
  const boundary = 8 + 4 * 1024 * 1024
  const full = chunk('IDAT', stream)
  for (const split of [0, boundary - start.size - 10, boundary - start.size - 14]) {
    const parts = split ? [chunk('IDAT', stream.subarray(0, split)), chunk('IDAT', stream.subarray(split))] : [full]
    const input = await readPng16(new Blob([start, ...parts, end]), width, height)
    assert.equal(input.data.at(-1), 0x1234)
  }
  full[full.length - 1] ^= 1
  await assert.rejects(readPng16(new Blob([start, full, end]), width, height))
})

test('RGBA16 直接合成白底，保留不透明像素的低位和半透明边缘', async () => {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(3)
  header.writeUInt32BE(1, 4)
  header.set([16, 6], 8)
  const row = Buffer.alloc(25)
  const codes = [1, 2, 3, 65535, 22, 50, 77, 0, 0, 1, 65534, 32768]
  for (let i = 0; i < codes.length; i++) row.writeUInt16BE(codes[i], 1 + 2 * i)
  const file = new Blob([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header),
    chunk('IDAT', deflateSync(row)), chunk('IEND', Buffer.alloc(0))])
  const source = await readPng16(file, 3, 1)
  assert.deepEqual([...source.data], [1, 2, 3, 65535, 65535, 65535, 32767, 32768, 65534])
})

test('invalid PNG, changing dimensions, color keys, foreign transfer and unrecognized ICC fail closed', async () => {
  const bad = new Uint8Array(await png().arrayBuffer())
  bad[36] ^= 1
  const icc = Buffer.from(outputSrgbIcc)
  icc[100] ^= 1
  const images = [
    new Blob([bad]), new Blob([png(), 'garbage']), png([], bytes => { bytes[0] = 5 }),
    png([chunk('tRNS', Buffer.alloc(6))]), png([chunk('eXIf', Buffer.alloc(32))]),
    png([chunk('iCCP', Buffer.concat([Buffer.from('sRGB\0\0'), deflateSync(icc)]))]),
    png([chunk('gAMA', Buffer.alloc(4))]), png([chunk('cICP', Buffer.of(1, 16, 0, 1))]),
  ]
  for (const image of images) await assert.rejects(readPng16(image, 2, 5))
  await assert.rejects(readPng16(png(), 5, 2))
})

const noop = () => {}
const neverCanvas = async () => assert.fail('must not route a 16-bit file through canvas')
const photo: Photo = { id: 'example', name: 'a.dng', edit: blank(), width: 2, height: 5, thumb: '', exported: false }
const request: OutputRequest = { photo, precision: true, maxEdge: 0, format: 'image/png', quality: 95 }
const signal = new AbortController().signal

test('one 16-bit proof can change codec and JPEG budget, then releases the worker before batch delivery', async () => {
  let renders = 0, releases = 0, encodes = 0
  const encoder = new OutputEncoder(async () => {
    renders++
    return {
      width: 2, height: 5, backend: { kind: 'cpu', reason: 'software' },
      encode: async (type, quality) => {
        encodes++
        return new Blob([new Uint8Array(600 + quality * 10)], { type })
      },
      release: () => { releases++ },
    }
  })
  const ordinary = { ...request, precision: undefined }
  assert.notEqual(outputKey(ordinary), outputKey(request))
  const proof = await encoder.prepare(request, neverCanvas, signal, noop, true)
  assert.equal(proof.backend?.kind, 'cpu')
  const jpeg: OutputRequest = { ...request, format: 'image/jpeg', jpegLimit: { unit: 'KiB', value: 1 } }
  const limited = await encoder.prepare(jpeg, neverCanvas, signal, noop, true)
  assert.equal(limited.quality, 42)
  assert.equal(limited.blob.size, 1020)
  const tiff: OutputRequest = { ...request, format: 'image/tiff' }
  const next = await encoder.prepare(tiff, neverCanvas, signal, noop, true)
  assert.equal(next.blob.type, 'image/tiff')
  assert.equal(renders, 1)
  assert.equal(releases, 0)
  encoder.beginBatch([tiff])
  assert.equal(releases, 1)
  const calls = encodes
  assert.equal(await encoder.prepare(tiff, neverCanvas, signal, noop), next)
  assert.equal(encodes, calls)
  encoder.clear()
  assert.equal(releases, 1)
  await assert.rejects(encoder.prepare({ ...tiff, precision: undefined }, neverCanvas, signal, noop), /像素/)
  await assert.rejects(encoder.prepare({ ...request, detail: { strength: 10 } }, neverCanvas, signal, noop), /长边/)
})

test('cancellation and failures discard uncommitted 16-bit proofs', async () => {
  const controller = new AbortController()
  let releases = 0
  const encoder = new OutputEncoder(async () => ({
    width: 2, height: 5, backend: { kind: 'cpu', reason: 'software' },
    encode: async (_, quality) => {
      if (quality === 10) throw Error('codec failed')
      controller.abort()
      return new Blob()
    },
    release: () => { releases++ },
  }))
  await assert.rejects(encoder.prepare(request, neverCanvas, controller.signal, noop, true), /abort/i)
  await assert.rejects(encoder.prepare({ ...request, quality: 10 }, neverCanvas, signal, noop, true), /codec/)
  assert.equal(releases, 2)
})

test('advanced output settings do not opt old export presets in, and filenames match the codec', () => {
  const precise = { ...defaultSettings, format: 'image/tiff', precision: true }
  const presets = [{ name: 'Original', settings: defaultSettings }, { name: 'Deep', settings: precise }]
  assert.deepEqual(readExports(JSON.stringify({ presets })), { presets, last: undefined })
  const invalid = { ...precise, precision: false }
  assert.equal(readExports(JSON.stringify({ last: invalid })).last, undefined)
  assert.equal(planFiles([photo], { kind: 'suffix', text: '' }, 'image/tiff')[0].name, 'a.tiff')
  for (const key of ['高级输出', '高精度处理', '部分效果需要普通导出，请关闭高精度处理以保留全部效果', 'WebGPU 不可用'])
    assert.doesNotMatch(translate('en-US', key), /\p{Script=Han}/u)
})

const automatic: OutputRequest = {
  ...request, precision: undefined, photo: { ...photo, raw: true, precisionSource: 'raw' },
}
const standard = async () => ({
  width: 2, height: 5,
  toBlob(done: BlobCallback, type: string) { done(new Blob(['8-bit'], { type })) },
}) as HTMLCanvasElement

test('RAW, JPEG and RGB16 PNG use precision automatically while legacy edits retain their appearance', async () => {
  const attempts: Photo[] = []
  const encoder = new OutputEncoder(async prepared => {
    attempts.push(prepared)
    return {
      width: 2, height: 5, backend: { kind: 'cpu', reason: 'software' },
      encode: async type => new Blob(['precision'], { type }),
      release: noop,
    }
  })
  const png16: Photo = { ...photo, name: 'ramp.png', precisionSource: 'png16' }
  const raw = automatic.photo
  const jpeg: OutputRequest = { ...automatic, format: 'image/jpeg' }
  const proof = await encoder.prepare(jpeg, neverCanvas, signal, noop, true)
  assert.equal(proof.backend?.kind, 'cpu')
  assert.equal(proof.fallback, undefined)
  assert.equal(await encoder.prepare(jpeg, neverCanvas, signal, noop), proof)
  assert.equal((await encoder.prepare({ ...automatic, photo: png16 }, neverCanvas, signal, noop)).backend?.kind, 'cpu')
  for (const legacy of [{ ...raw, precisionSource: undefined }, { ...png16, precisionSource: undefined }, { ...png16, transparent: true }]) {
    const file = await encoder.prepare({ ...automatic, photo: legacy }, standard, signal, noop)
    assert.equal(file.backend, undefined)
    assert.equal(file.fallback, undefined)
  }
  const jpegPhoto: Photo = { ...photo, name: 'a.jpg', precisionSource: 'srgb' }
  assert.ok((await encoder.prepare({ ...automatic, photo: jpegPhoto }, neverCanvas, signal, noop)).backend)
  assert.deepEqual(attempts, [raw, png16, jpegPhoto])
})

test('incompatible export look keeps its analysis, every edit and warnings on standard fallback', async () => {
  const image = structuredClone(automatic.photo)
  image.edit.values.exposure = 0.4
  image.width = 12001
  image.edit.develop = { ...developDefaults, neural: 67, model: 'denoise' }
  const decoded = { width: 2, height: 5 } as HTMLCanvasElement
  let analyses = 0, renders = 0, precise = 0
  const look = {
    key: 'denoise',
    async prepare() {
      analyses++
      return { photo: image, decoded, warnings: ['未识别到衣物'] }
    },
  }
  const encoder = new OutputEncoder(async () => { precise++; throw Error('unexpected') })
  const render: RenderPhoto = async (prepared, _edge, _detail, _noise, canvas) => {
    renders++
    assert.equal(prepared, image)
    assert.equal(prepared.edit.develop?.neural, 67)
    assert.equal(prepared.edit.values.exposure, 0.4)
    assert.equal(canvas, decoded)
    assert.deepEqual([canvas.width, canvas.height], [2, 5])
    return standard()
  }
  const spec = { ...automatic, look }
  const proof = await encoder.prepare(spec, render, signal, noop, true)
  assert.equal(proof.backend, undefined)
  assert.equal(proof.fallback, 'AI 降噪支持长边不超过 12000 像素且不超过 6400 万像素的照片')
  assert.deepEqual(proof.warnings, ['未识别到衣物'])
  assert.equal(await encoder.prepare(spec, render, signal, noop), proof)
  assert.deepEqual([analyses, renders, precise], [1, 1, 0])
})

test('automatic fallback covers decoder errors and codec failure after a retained proof, without a second analysis', async () => {
  let analyses = 0, releases = 0, renders = 0
  const look = {
    key: 'exposure',
    async prepare() {
      analyses++
      const image = structuredClone(automatic.photo)
      image.edit.values.exposure = -0.5
      return { photo: image }
    },
  }
  const render: RenderPhoto = async prepared => {
    renders++
    assert.equal(prepared.edit.values.exposure, -0.5)
    return standard()
  }
  const encoder = new OutputEncoder(async () => ({
    width: 2, height: 5, backend: { kind: 'cpu', reason: 'software' },
    encode: async type => {
      if (type === 'image/png') throw Error('private codec diagnostic')
      return new Blob(['ok'], { type })
    },
    release: () => { releases++ },
  }))
  const spec = { ...automatic, look }
  const jpeg: OutputRequest = { ...spec, format: 'image/jpeg' }
  assert.ok((await encoder.prepare(jpeg, neverCanvas, signal, noop, true)).backend)
  const proof = await encoder.prepare(spec, render, signal, noop, true)
  assert.equal(proof.fallback, '高精度编码失败')
  assert.equal(proof.backend, undefined)
  assert.equal(proof.blob.type, 'image/png')
  assert.equal(await encoder.prepare(spec, neverCanvas, signal, noop), proof)
  assert.deepEqual([analyses, releases, renders], [1, 1, 1])
  for (const [message, reason] of [['private decode diagnostic', '无法读取或处理高精度原片'], ['可用内存不足', '可用内存不足']]) {
    const failed = new OutputEncoder(async () => { throw Error(message) })
    const file = await failed.prepare(spec, render, signal, noop)
    assert.equal(file.fallback, reason)
    await assert.rejects(failed.prepare({ ...spec, precision: true }, neverCanvas, signal, noop), { message })
  }
})

test('export stops on a changed original instead of retrying against a different file', async () => {
  for (const message of ['原片已变化', '原片尺寸已变化']) {
    const encoder = new OutputEncoder(async () => { throw Error(message) })
    await assert.rejects(encoder.prepare(automatic, neverCanvas, signal, noop), { message })
  }
})

test('automatic handling never retries cancellation or an impossible JPEG limit through standard rendering', async () => {
  let releases = 0
  const encoder = new OutputEncoder(async () => ({
    width: 2, height: 5, backend: { kind: 'cpu', reason: 'software' },
    encode: async type => new Blob(['too big'], { type }),
    release: () => { releases++ },
  }))
  await assert.rejects(encoder.prepare({
    ...automatic, format: 'image/jpeg', jpegLimit: { value: 0.001, unit: 'KiB' },
  }, neverCanvas, signal, noop), JpegSizeError)
  assert.equal(releases, 1)
  const controller = new AbortController()
  const stopped = new OutputEncoder(async () => {
    controller.abort()
    throw Error('late response')
  })
  await assert.rejects(stopped.prepare(automatic, neverCanvas, controller.signal, noop), { name: 'AbortError' })
})

test('automatic export respects the actual output size over a stored enlargement', async () => {
  const spec = { ...automatic, photo: structuredClone(automatic.photo) }
  spec.photo.edit.detail = { model: 'bicubic', strength: 0 }
  const encoder = new OutputEncoder(async () => ({
    width: 2, height: 5, backend: { kind: 'cpu', reason: 'software' },
    encode: async type => new Blob(['ok'], { type }),
    release: noop,
  }))
  assert.ok((await encoder.prepare(spec, neverCanvas, signal, noop)).backend)
  const doubled = await encoder.prepare({ ...spec, detail: spec.photo.edit.detail }, async (_photo, _edge, detail) => {
    assert.equal(detail?.model, 'bicubic')
    return standard()
  }, signal, noop)
  assert.equal(doubled.fallback, '放大 2 倍')
})
