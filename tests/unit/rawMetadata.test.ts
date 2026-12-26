import assert from 'node:assert/strict'
import test from 'node:test'
import { backfillCamera, needsCamera } from '../../src/app/rawMetadata.ts'
import { replay, type PhotoChange } from '../../src/core/photoHistory.ts'
import type { Library, Photo } from '../../src/core/model.ts'
import { developDefaults } from '../../src/engine/develop/settings.ts'
import { rawStart } from '../../src/engine/develop/rawRecipes.ts'
import { measuredNoise } from '../../src/engine/develop/meter.ts'

const raw = {
  id: 'source',
  raw: true,
  width: 6000,
  height: 4000,
  thumb: 'a',
  stars: 0,
  flag: false,
  exported: false,
  edit: { values: { exposure: 0 } },
} as Photo
const jpeg = { ...raw, id: 'jpeg', raw: false }
const camera = { iso: 2500, model: 'Test', bayer: true }
function project(photos: Photo[]): Library {
  return {
    projects: [{ id: 'main', name: 'Test', current: photos[0]?.id ?? '', photos }],
    active: 'main',
    presets: [],
  }
}

test('deferred RAW camera metadata preserves a newer edit, export, rating and unrelated rows', () => {
  const updated = { ...raw, edit: { values: { exposure: 0.5 } }, stars: 4, exported: true } as Photo
  const current = project([updated, jpeg])
  const result = backfillCamera(current, 'main', raw, camera)!
  const [photo, second] = result.library.projects[0].photos
  assert.deepEqual(photo, { ...updated, camera })
  assert.equal(photo.edit, updated.edit)
  assert.equal(second, jpeg)
  assert.equal(current.projects[0].photos[0].camera, undefined)
  assert.equal(rawStart('高感人像', developDefaults, photo.camera).fbdd, 1)
  const noise = { y: 4, color: 6 }
  assert.ok(
    measuredNoise(noise, developDefaults, photo.camera?.iso).luminance >
      measuredNoise(noise, developDefaults, NaN).luminance,
  )
  assert.equal(needsCamera(photo), false)
  assert.equal(backfillCamera(result.library, 'main', raw, camera), undefined)
})

test('backfill only supplies missing camera values, including an explicit non-Bayer flag', () => {
  const saved = { ...raw, camera: { iso: 1600, model: 'Existing' } }
  const first = backfillCamera(project([saved]), 'main', saved, { ...camera, bayer: false })!
  const photo = first.library.projects[0].photos[0]
  assert.deepEqual(photo.camera, { iso: 1600, model: 'Existing', bayer: false })
  assert.equal(needsCamera(photo), false)
  assert.equal(rawStart('高感人像', developDefaults, photo.camera).fbdd, 0)
  const partial = { ...raw, camera: { iso: 0, bayer: false } }
  const second = backfillCamera(project([partial]), 'main', raw, camera)!
  assert.deepEqual(second.library.projects[0].photos[0].camera, { ...camera, bayer: false })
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
  const rated = { ...copy, stars: 5 }
  const actions: PhotoChange[] = [
    { title: '原片评分', before: [raw], after: [raw] },
    { title: '创建副本', before: [], after: [copy], copies: { sources: [raw.id], selection: [raw.id] } },
    { title: '评分', before: [copy], after: [rated] },
  ]
  const result = backfillCamera(project([raw, rated]), 'main', copy, camera)!
  const history = result.remember(actions)
  assert.deepEqual(
    history.map((a) => a.title),
    actions.map((a) => a.title),
  )
  assert.equal(history[0], actions[0])
  assert.equal(actions[1].after[0].camera, undefined)
  const start = result.library.projects[0].photos
  const undo = replay(start, history, 3, 2)
  assert.deepEqual(undo.photos, [raw, { ...copy, camera }])
  const remove = replay(undo.photos, history, 2, 1)
  assert.deepEqual(remove.photos, [raw])
  assert.deepEqual(replay(remove.photos, history, 1, 3).photos, start)
})
