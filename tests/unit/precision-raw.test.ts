import test from 'node:test'
import assert from 'node:assert/strict'
import { cp, mkdir, mkdtemp, writeFile, rm, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { openLibrary } from '../../desktop/library.cjs'
import raw from '../../desktop/raw.cjs'
import { blank } from '../../src/core/model.ts'
import { renderCpu } from '../../src/engine/precision/cpu.ts'
import { makeDng } from '../fixtures/dng.mjs'
import { fromRawFrame, checkSurface, type RawLinearFrame } from '../../src/engine/precision/surface.ts'

const { readPrecisionRaw, frameResponse } = createRequire(import.meta.url)('../../desktop/raw/linear.cjs')
function decoderFor(catalog: ReturnType<typeof openLibrary>) {
  return async (file: string, fbdd = 0, recover: unknown = false, signal?: AbortSignal) => {
    const [entry] = await catalog.scan([file])
    return readPrecisionRaw(catalog, entry?.id, { fbdd, recover, signal })
  }
}

test('WASM exports a separate packed linear RGB16 raster at native orientation without automatic brightening', async (t) => {
  const root = join(process.cwd(), '.cache')
  await mkdir(root, { recursive: true })
  const dir = await mkdtemp(join(root, 'imagestride-linear-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  // Force the real catalogue fallback without touching the installed helper.
  await cp('desktop/raw', join(dir, 'desktop/raw'), { recursive: true })
  await cp('desktop/raw.cjs', join(dir, 'desktop/raw.cjs'))
  const catalog = openLibrary(':memory:', createRequire(import.meta.url)(join(dir, 'desktop/raw.cjs')))
  t.after(() => catalog.close())
  const decodeLinear = decoderFor(catalog)
  const file = join(dir, '渐变.DNG')
  const bytes = makeDng(6)
  await writeFile(file, bytes)
  const [plain, recovery] = await Promise.all([decodeLinear(file), decodeLinear(file, 1, true)])
  assert.deepEqual([plain.width, plain.height, plain.stride, plain.whiteLevel], [80, 120, 480, 65535])
  assert.equal(plain.variant.decoder, 'libraw-wasm')
  assert.equal(recovery.variant.fbdd, 1)
  assert.equal(recovery.variant.recover, true)
  const surface = fromRawFrame(recovery)
  checkSurface(surface)
  assert.equal(surface.data.buffer, recovery.data)
  assert.equal(surface.scale, 1)
  assert.equal(surface.protect, true)
  assert.ok(new Set(surface.data).size > 256)
  assert.ok(surface.data.some((v) => v > 32768))
  assert.ok(surface.data.some((v) => v % 257))
  assert.deepEqual(await readFile(file), bytes)
  await assert.rejects(decodeLinear(file, 3))
  await assert.rejects(decodeLinear(file, 0, 1))
  await assert.rejects(decodeLinear(file + '.png'))
})

test('surface validation rejects wrong white point, transfer, orientation, row layout and impossible budgets', () => {
  const frame: RawLinearFrame = {
    width: 2, height: 1, channels: 3, stride: 12, format: 'rgb16', byteOrder: 'le',
    colorSpace: 'linear-srgb', orientation: 1, blackLevel: 0, whiteLevel: 65535, transfer: 'linear',
    variant: { decoder: 'libraw-native', version: '0.22.3-Release', fbdd: 0, recover: false },
    data: new ArrayBuffer(12),
  }
  const view = new DataView(frame.data)
  view.setUint16(0, 0x12ab, true)
  const surface = fromRawFrame(frame)
  assert.equal(surface.data[0], 0x12ab)
  for (const override of [
    { width: 0 }, { width: 1.5 }, { width: 40_000, height: 20_000 },
    { channels: 4 }, { colorSpace: 'srgb' }, { format: 'rgb16be' }, { stride: 16 },
    { blackLevel: 1 }, { whiteLevel: 4095 }, { byteOrder: 'be' }, { transfer: 'srgb' },
    { variant: { ...frame.variant, version: ' ' } }, { variant: { ...frame.variant, decoder: 'unknown' } },
    { orientation: 6 }, { scale: 2 }, { data: new ArrayBuffer(14) }, { variant: { fbdd: -1 } },
  ]) assert.throws(() => fromRawFrame({ ...frame, ...override } as RawLinearFrame))
  assert.throws(() => checkSurface({ ...surface, transfer: 'srgb', scale: 2 }))
})

test('cancelled active and queued RAW frames cannot delay or corrupt the next export', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'imagestride-cancel-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const catalog = openLibrary(':memory:', raw)
  t.after(() => catalog.close())
  const decodeLinear = decoderFor(catalog)
  const file = join(dir, 'cancel.dng')
  await writeFile(file, makeDng())
  const active = new AbortController()
  const queued = new AbortController()
  const a = decodeLinear(file, 0, false, active.signal)
  const b = decodeLinear(file, 0, false, queued.signal)
  queued.abort()
  queueMicrotask(() => active.abort())
  await Promise.all([assert.rejects(a, { name: 'AbortError' }), assert.rejects(b, { name: 'AbortError' })])
  assert.equal(fromRawFrame(await decodeLinear(file)).width, 120)
})

test('catalogue reads use the authorized ID exactly once, with no direct retry on rejection or abort', async () => {
  const options = { fbdd: 2, recover: true, signal: new AbortController().signal }
  let calls = 0
  const catalog = {
    original() { assert.fail('Bypassed the library') },
    async readRawLinear(id: string, args: typeof options) {
      assert.equal(id, 'catalog-id')
      assert.deepEqual(args, options)
      assert.equal(args.signal, options.signal)
      if (++calls === 1) return 'native-frame'
      throw Error('original changed')
    },
  }
  assert.equal(await readPrecisionRaw(catalog, 'catalog-id', options), 'native-frame')
  await assert.rejects(readPrecisionRaw(catalog, 'catalog-id', options), /original changed/)
  await assert.rejects(readPrecisionRaw(catalog, 'catalog-id', { signal: AbortSignal.abort() }), { name: 'AbortError' })
  await assert.rejects(readPrecisionRaw({ original: catalog.original }, 'catalog-id', options), /readRawLinear/)
  assert.equal(calls, 2)
})

test('multichunk native wire preserves scene linear exposure including protected midtones', async () => {
  const width = 1201, height = 300
  const data = new ArrayBuffer(width * height * 6)
  const codes = [0, 1, 2, 4096, 16384, 32768, 51000, 60000, 65000, 65535]
  const bytes = new DataView(data)
  for (let i = 0; i < codes.length * 3; i++) bytes.setUint16(i * 2, codes[Math.floor(i / 3)], true)
  bytes.setUint16(data.byteLength - 2, 0xb6b5, true)
  for (const recover of [false, true]) {
    const response: Response = frameResponse({
      width, height, stride: width * 6, channels: 3, format: 'rgb16', byteOrder: 'le', data,
      colorSpace: 'linear-srgb', orientation: 1, blackLevel: 0, whiteLevel: 65535, transfer: 'linear',
      variant: { decoder: 'libraw-native', version: '0.22.3-Release', fbdd: 0, recover },
    })
    assert.equal(response.headers.get('cache-control'), 'no-store')
    assert.equal(Number(response.headers.get('content-length')), data.byteLength)
    const metadata = JSON.parse(response.headers.get('x-imagestride-frame')!)
    const surface = fromRawFrame({ ...metadata, data: await response.arrayBuffer() })
    assert.equal(surface.scale, 1)
    assert.equal(surface.protect, recover)
    assert.equal(surface.transfer, undefined)
    assert.equal(surface.data.at(-1), 0xb6b5)
    const edit = blank()
    edit.softExposure = false
    edit.values.exposure = -0.5
    const result = renderCpu(surface, edit, 0)
    for (let i = 0; i < codes.length; i++) {
      const x = codes[i] / 65535 * 2 ** -0.5
      const y = recover && x > .48 ? 1 - .52 * Math.exp((.48 - x) / .52) : x
      const expected = Math.round(65535 * (y <= .0031308 ? y * 12.92 : 1.055 * y ** (1 / 2.4) - .055))
      assert.ok(Math.abs(result.data[i * 3] - expected) <= 1)
    }
  }
  assert.throws(() => frameResponse({ width, height, data: new ArrayBuffer(2) }))
})
