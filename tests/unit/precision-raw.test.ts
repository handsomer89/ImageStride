import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, rm, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { makeDng } from '../fixtures/dng.mjs'
import { fromRawFrame, checkSurface, type RawLinearFrame } from '../../src/engine/precision/surface.ts'

const { decodeLinear } = createRequire(import.meta.url)('../../desktop/raw.cjs')

test('WASM exports a separate packed linear RGB16 raster at native orientation with explicit headroom', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'imagestride-linear-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, '渐变.DNG')
  const bytes = makeDng(6)
  await writeFile(file, bytes)
  const [plain, recovery] = await Promise.all([decodeLinear(file), decodeLinear(file, 1, true)])
  assert.deepEqual([plain.width, plain.height, plain.stride, plain.scale], [80, 120, 480, 1])
  assert.deepEqual(recovery.variant, { fbdd: 1, recover: true })
  const surface = fromRawFrame(recovery)
  checkSurface(surface)
  assert.equal(surface.data.buffer, recovery.data)
  assert.equal(surface.scale, 2)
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
    width: 2, height: 1, channels: 3, stride: 12, format: 'rgb16le',
    colorSpace: 'linear-srgb', orientation: 1, scale: 1,
    variant: { fbdd: 0, recover: false }, data: new ArrayBuffer(12),
  }
  const view = new DataView(frame.data)
  view.setUint16(0, 0x12ab, true)
  const surface = fromRawFrame(frame)
  assert.equal(surface.data[0], 0x12ab)
  for (const override of [
    { width: 0 }, { width: 1.5 }, { width: 40_000, height: 20_000 },
    { channels: 4 }, { colorSpace: 'srgb' }, { format: 'rgb16be' }, { stride: 16 },
    { orientation: 6 }, { scale: 2 }, { data: new ArrayBuffer(14) }, { variant: { fbdd: -1 } },
  ]) assert.throws(() => fromRawFrame({ ...frame, ...override } as RawLinearFrame))
  assert.throws(() => checkSurface({ ...surface, transfer: 'srgb', scale: 2 }))
})

test('cancelled active and queued RAW frames cannot delay or corrupt the next export', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'imagestride-cancel-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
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
