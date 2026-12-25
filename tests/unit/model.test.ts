import test from 'node:test'
import assert from 'node:assert/strict'
import {
  blank,
  patchValues,
  syncEdit,
  transform,
  activeValues,
  adjust,
  type Photo,
} from '../../src/core/model.ts'

test('selective sync protects explicit zeros and leaves local geometry alone', () => {
  const source = patchValues(blank(), { temp: 15, exposure: 1, whites: 20 })
  const edit = patchValues(blank(), { exposure: 0.3 }, false)
  const target = patchValues({ ...edit, spots: [{ x: 0.2, y: 0.4, r: 0.1 }] }, { exposure: 0 })
  const synced = syncEdit(source, target, ['temp', 'exposure'], true)
  assert.equal(synced.values.temp, 15)
  assert.equal(synced.values.exposure, 0)
  assert.equal(synced.values.whites, 0)
  assert.deepEqual(synced.spots, target.spots)
  assert.deepEqual(syncEdit(source, synced, ['temp', 'exposure'], true), synced)
  assert.equal(syncEdit(source, target, ['exposure'], false).values.exposure, 1)
})

test('each face retains its own settings and cannot transfer its position across images', () => {
  const a = { x: 0.2, y: 0.3, size: 0.1 }
  const b = { x: 0.7, y: 0.3, size: 0.12 }
  const first = adjust({ ...blank(), face: a }, { smooth: 55 })
  const second = adjust({ ...first, face: b }, { smooth: 12, even: 22 })
  assert.equal(activeValues({ ...second, face: a }).smooth, 55)
  assert.equal(activeValues(second).smooth, 12)
  assert.equal(activeValues({ ...second, face: null }).smooth, 0)
  assert.deepEqual(syncEdit(second, blank(), ['smooth', 'even'], false), blank())
})

test('four rotations preserve normalized crop, face, spot and displacement', () => {
  const edit = {
    ...blank(),
    crop: { x: 0.25, y: 0.5, w: 0.5, h: 0.25 },
    face: { x: 0.25, y: 0.25, size: 0.125 },
    spots: [{ x: 0.25, y: 0.125, r: 0.25 }],
    warps: [{ x: 0.75, y: 0.25, r: 0.125, dx: 0.125, dy: 0.25 }],
  }
  const p: Photo = {
    id: 'test',
    width: 800,
    height: 400,
    name: '',
    edit,
    thumb: '',
    stars: 0,
    flag: false,
    exported: false,
  }
  for (let i = 0; i < 4; i++) p.edit = transform(p, true)
  assert.deepEqual(p.edit, edit)
  p.edit = transform(p, false)
  p.edit = transform(p, false)
  assert.deepEqual(p.edit, edit)
})
