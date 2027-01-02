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

const { frameResponse } = createRequire(import.meta.url)('../../desktop/raw/linear.cjs')
function decoderFor(catalog: ReturnType<typeof openLibrary>) {
  return async (file: string, signal?: AbortSignal) => {
    const [entry] = await catalog.scan([file])
    return catalog.readRawLinear(entry?.id, { signal })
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
  const plain = await decodeLinear(file)
  assert.deepEqual([plain.width, plain.height, plain.stride, plain.whiteLevel], [80, 120, 480, 65535])
  assert.equal(plain.variant.decoder, 'libraw-wasm')
  const surface = fromRawFrame(plain)
  checkSurface(surface)
  assert.equal(surface.data.buffer, plain.data)
  assert.equal(surface.scale, 1)
  assert.ok(new Set(surface.data).size > 256)
  assert.ok(surface.data.some((v) => v > 32768))
  assert.ok(surface.data.some((v) => v % 257))
  assert.deepEqual(await readFile(file), bytes)
  await assert.rejects(decodeLinear(file + '.png'))
})

test('surface validation rejects wrong white point, transfer, orientation, row layout and impossible budgets', () => {
  const frame: RawLinearFrame = {
    width: 2, height: 1, channels: 3, stride: 12, format: 'rgb16', byteOrder: 'le',
    colorSpace: 'linear-srgb', orientation: 1, blackLevel: 0, whiteLevel: 65535, transfer: 'linear',
    scale: 1.625, variant: { decoder: 'libraw-native', version: '0.22.3-Release' },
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
    { orientation: 6 }, { scale: 0 }, { scale: NaN }, { scale: Infinity }, { scale: 65536 }, { data: new ArrayBuffer(14) },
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
  const a = decodeLinear(file, active.signal)
  const b = decodeLinear(file, queued.signal)
  queued.abort()
  queueMicrotask(() => active.abort())
  await Promise.all([assert.rejects(a, { name: 'AbortError' }), assert.rejects(b, { name: 'AbortError' })])
  assert.equal(fromRawFrame(await decodeLinear(file)).width, 120)
})

test('camera WB normalizes once, including the optional second green', () => {
  const { cameraScale } = createRequire(import.meta.url)('../../desktop/raw/camera.cjs')
  assert.equal(cameraScale(1.615234375, 1, 1.560546875, 0), 1.615234375)
  assert.equal(cameraScale(2.1796875, 1, 1.421875, 1), 2.1796875)
  assert.equal(cameraScale(2992, 1024, 1924, 1024), 2992 / 1024)
  assert.equal(cameraScale(512, 256, 400, 128), 4)
  for (const bad of [0, -1, Infinity, NaN, 1e-18]) assert.equal(cameraScale(bad, 1, 2, 0), 1)
})

test('multichunk native wire preserves scene linear exposure including protected midtones', async () => {
  const width = 1201, height = 300
  const data = new ArrayBuffer(width * height * 6)
  const codes = [0, 1, 2, 4096, 16384, 32768, 51000, 60000, 65000, 65535]
  const bytes = new DataView(data)
  for (let i = 0; i < codes.length * 3; i++) bytes.setUint16(i * 2, codes[Math.floor(i / 3)], true)
  bytes.setUint16(data.byteLength - 2, 0xb6b5, true)
  for (const scale of [1, 1.615234375, 2.1796875]) {
    const response: Response = frameResponse({
      width, height, stride: width * 6, channels: 3, format: 'rgb16', byteOrder: 'le', data,
      colorSpace: 'linear-srgb', orientation: 1, blackLevel: 0, whiteLevel: 65535, transfer: 'linear',
      scale, variant: { decoder: 'libraw-native', version: '0.22.3-Release' },
    })
    assert.equal(response.headers.get('cache-control'), 'no-store')
    assert.equal(Number(response.headers.get('content-length')), data.byteLength)
    const metadata = JSON.parse(response.headers.get('x-imagestride-frame')!)
    const surface = fromRawFrame({ ...metadata, data: await response.arrayBuffer() })
    assert.equal(surface.scale, scale)
    assert.equal(surface.transfer, undefined)
    assert.equal(surface.data.at(-1), 0xb6b5)
    const edit = blank()
    edit.softExposure = false
    edit.values.exposure = -0.5
    const result = renderCpu(surface, edit, 0)
    for (let i = 0; i < codes.length; i++) {
      const x = codes[i] / 65535 * scale * 2 ** -0.5
      const y = x > .48 ? 1 - .52 * Math.exp((.48 - x) / .52) : x
      const expected = Math.round(65535 * (y <= .0031308 ? y * 12.92 : 1.055 * y ** (1 / 2.4) - .055))
      assert.ok(Math.abs(result.data[i * 3] - expected) <= 1)
    }
  }
  assert.throws(() => frameResponse({ width, height, data: new ArrayBuffer(2) }))
})
