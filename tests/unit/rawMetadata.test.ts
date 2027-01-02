import assert from 'node:assert/strict'
import test from 'node:test'
import { backfillCamera, needsCamera } from '../../src/app/rawMetadata.ts'
import { jumpTo, recordChange, type Histories } from '../../src/core/photoHistory.ts'
import type { Library, Photo } from '../../src/core/model.ts'
import { developDefaults } from '../../src/engine/develop/settings.ts'
import { measuredNoise } from '../../src/engine/develop/meter.ts'

const raw = {
  id: 'source',
  raw: true,
  width: 6000,
  height: 4000,
  thumb: 'a',
  exported: false,
  edit: { values: { exposure: 0 } },
} as Photo
const jpeg = { ...raw, id: 'jpeg', raw: false }
const camera = { iso: 2500, model: 'Test' }
function project(photos: Photo[]): Library {
  return {
    projects: [{ id: 'main', name: 'Test', current: photos[0]?.id ?? '', photos }],
    active: 'main',
    presets: [],
  }
}

test('deferred RAW camera metadata preserves a newer edit, export, favorite and unrelated rows', () => {
  const updated = { ...raw, edit: { values: { exposure: 0.5 } }, favorite: true, exported: true } as Photo
  const current = project([updated, jpeg])
  const result = backfillCamera(current, 'main', raw, camera)!
  const [photo, second] = result.projects[0].photos
  assert.deepEqual(photo, { ...updated, camera })
  assert.equal(photo.edit, updated.edit)
  assert.equal(second, jpeg)
  assert.equal(current.projects[0].photos[0].camera, undefined)
  const noise = { y: 4, color: 6 }
  assert.ok(
    measuredNoise(noise, developDefaults, photo.camera?.iso).luminance >
      measuredNoise(noise, developDefaults, NaN).luminance,
  )
  assert.equal(needsCamera(photo), false)
  assert.equal(backfillCamera(result, 'main', raw, camera), undefined)
})

test('backfill only supplies missing camera values and preserves existing metadata', () => {
  const saved = { ...raw, camera: { iso: 1600, model: 'Existing' } }
  assert.equal(needsCamera(saved), false)
  assert.equal(backfillCamera(project([saved]), 'main', saved, camera), undefined)
  const partial = { ...raw, camera: { iso: 0, model: 'Existing' } }
  const second = backfillCamera(project([partial]), 'main', raw, camera)!
  assert.deepEqual(second.projects[0].photos[0].camera, { ...camera, model: 'Existing' })
  assert.equal(needsCamera(jpeg), false)
  assert.equal(needsCamera(undefined), false)
  assert.equal(backfillCamera(project([raw]), 'main', raw, {}), undefined)
})

test('relinked, removed, switched and trashed sources ignore stale asynchronous camera data', () => {
  const original = project([raw])
  for (const library of [
    project([]),
    project([jpeg]),
    project([{ ...raw, thumb: 'relinked' }]),
    project([{ ...raw, width: 640 }]),
    project([{ ...raw, raw: false }]),
    { ...original, active: 'other' },
    { ...original, projects: [{ ...original.projects[0], trashed: true }] },
  ])
    assert.equal(backfillCamera(library, 'main', raw, camera), undefined)
})

test('undo, redo and virtual copies retain recovered metadata without a new step', () => {
  const copy = { ...raw, id: 'copy', copyOf: raw.id }
  const saved = { ...copy, favorite: true }
  const histories: Histories = new Map()
  recordChange(histories, { title: '收藏', before: [copy], after: [saved] })
  const result = backfillCamera(project([raw, saved]), 'main', copy, camera)!
  const live = { ...result.projects[0], current: copy.id }
  assert.equal(histories.get(copy.id)?.steps.length, 2)
  const undo = jumpTo(histories, live, 0)!
  assert.deepEqual(undo, [raw, { ...copy, camera }])
  assert.deepEqual(jumpTo(histories, { ...live, photos: undo }, 1), live.photos)
})
