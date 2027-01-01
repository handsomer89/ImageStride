import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createRequire } from 'node:module'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { blank, type Photo } from '../../src/core/model.ts'
import { developDefaults } from '../../src/engine/develop/settings.ts'
import { maxLinearBytes } from '../../desktop/raw/linear-limit.mjs'
import { checkDimensions } from '../../src/engine/precision/surface.ts'
import { precisionBudget, precisionFallbackReason, precisionPhoto } from '../../src/engine/precision/policy.ts'
import { translate } from '../../src/i18n/index.ts'
import { makeDng } from '../fixtures/dng.mjs'

const raw: Photo = { id: 'raw', name: 'sample.rw2', width: 12008, height: 8008,
  thumb: '', raw: true, precisionSource: 'raw', edit: blank(), exported: false }
const require = createRequire(import.meta.url)
const { openLibrary } = require('../../desktop/library.cjs')
const { linearRevision } = require('../../desktop/raw/linear.cjs')

test('RGB16 byte limit includes sensor shift optical margins and remains independent of HD scheduling', () => {
  assert.equal(raw.width * raw.height * 6, 576_960_384)
  assert.equal(maxLinearBytes, 576 * 1024 ** 2)
  checkDimensions(raw.width, raw.height)
  checkDimensions(12288, 8192)
  assert.throws(() => checkDimensions(12289, 8192))
  assert.throws(() => checkDimensions(65536, 2))
  assert.equal(precisionFallbackReason(raw), undefined)
  const neural = { ...raw, edit: { ...raw.edit, develop: { ...developDefaults, neural: 50 } } }
  const reason = precisionFallbackReason(neural)!
  assert.match(reason, /12000.*6400/)
  assert.match(translate('en-US', reason), /64 MP/)
  assert.equal(precisionFallbackReason({ ...neural, width: 8000, height: 6000 }, Error('AI 降噪失败')), 'AI 降噪失败')
  assert.match(precisionFallbackReason({ ...raw, width: 13000 })!, /576 MiB/)
  for (const pixels of [6008 * 4008, 48_000_000, 96_000_000, 12008 * 8008]) {
    const memory = { availableGiB: 10, ramGiB: 16 }
    const auto = precisionBudget(pixels, memory, true, true)
    assert.deepEqual(auto, { cache: true, allowed: true, edge: 2048 })
    assert.equal(precisionBudget(pixels, memory, true).cache, pixels <= 25_000_000)
    assert.equal(precisionBudget(pixels, { ...memory, availableGiB: 2 }, false).allowed, false)
    assert.equal(precisionBudget(pixels, undefined, true).allowed, pixels <= 25_000_000)
  }
  const pressure = precisionBudget(4200 * 2800, { ramGiB: 32, availableGiB: 3.1 }, false)
  assert.equal(pressure.allowed, true)
  assert.equal(pressure.cache, false)
  assert.equal(precisionBudget(48_000_000, { ramGiB: 12, availableGiB: 7 }, true).allowed, true)
  assert.equal(precisionBudget(1_000_000, { ramGiB: 16, availableGiB: 2.35 }, true, true).allowed, false)
  assert.equal(precisionBudget(96_160_064, { ramGiB: 16, availableGiB: 7 }, true, true).cache, false)
  assert.equal(precisionBudget(96_160_064, { ramGiB: 16, availableGiB: 5 }, true, true).allowed, false)
})

test('legacy marker, mismatched metadata and sample images never silently promote an old project', () => {
  assert.equal(precisionPhoto(raw), true)
  for (const changes of [{ sample: 0 }, { precisionSource: undefined }, { raw: false }])
    assert.equal(precisionPhoto({ ...raw, ...changes }), false)
  const reason = precisionFallbackReason(raw, Error('C:/sensitive-path'))
  assert.equal(reason, '无法读取或处理高精度原片')
  for (const label of [reason, '可用内存不足', 'PNG 色彩信息不兼容', '普通处理 · {0}', '高精度 · {0}',
    '超出 RGB16 576 MiB 或单边 65535 像素'])
    assert.doesNotMatch(translate('en-US', label), /\p{Script=Han}/u)
})

test('pending linear imports keep relocation checks, camera info and precision provenance across a real catalog save', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'precision-catalog-'))
  const path = join(folder, 'sensor.DNG')
  const db = join(folder, 'catalog.sqlite')
  const camera = { make: 'Demo', bayer: true, iso: 200 }
  const config = { rawExtensions: ['dng'], decodeRawLinear: async () => ({ camera, width: 120 }) }
  let catalog = openLibrary(db, config)
  t.after(async () => {
    await catalog.close()
    await rm(folder, { recursive: true, force: true })
  })
  await writeFile(path, makeDng(1))
  const [{ id }] = await catalog.scan([path])
  const before = await linearRevision(catalog, id)
  assert.deepEqual(await catalog.readRawLinear(id), { width: 120 })
  const stored = { ...raw, width: 120, height: 80, id, thumb: 'data:image/png;base64,AA==' }
  catalog.save({ active: 'p', projects: [{ id: 'p', current: id, photos: [stored] }] })
  await catalog.close()
  catalog = openLibrary(db, config)
  const saved = catalog.load().projects[0].photos[0]
  assert.deepEqual(saved.camera, camera)
  assert.equal(precisionPhoto(saved), true)
  assert.equal(await catalog.photoIndex(id), undefined)
  assert.equal(await linearRevision(catalog, id), before)
  await writeFile(path, makeDng(1, 122, 80))
  assert.notEqual(await linearRevision(catalog, id), before)
})
