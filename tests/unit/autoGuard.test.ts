import assert from 'node:assert/strict'
import test from 'node:test'
import { blank, isManual, modified, type Edit } from '../../src/core/model.ts'
import {
  changesShape,
  guardMethod,
  guardPaused,
  guardSource,
  recipeGuardSource,
  toggleGuard,
  withGuard,
} from '../../src/engine/guard/automatic.ts'
import { guardConfig, guardDefaults, paintGuard } from '../../src/engine/guard/mask.ts'
import { pack } from '../../src/engine/masks/raster.ts'
import { backgroundDefaults } from '../../src/engine/masks/backdrop.ts'
import type { PortraitEdit } from '../../src/engine/portrait/types.ts'

const matte = pack(2, 2, 1, Uint8Array.of(0, 255, 255, 0))
const map = pack(2, 2, 2, Uint8Array.of(0, 1, 1, 0, 199, 180, 180, 199))
const pose: PortraitEdit = {
  values: {},
  people: {},
  bodies: {},
  manual: [],
  landmarks: { faces: [[], []], bodies: [[]] },
}
const shot = { ...blank(), portrait: pose }

test('只对首次有效的形变或新增笔触准备保护，普通浏览、肤色和清零不启动', () => {
  assert.equal(changesShape(shot), false)
  assert.equal(
    changesShape({ ...shot, portrait: { ...pose, values: { acne: 34, rosy: 60, eyesLight: 37 } } }, shot),
    false,
  )
  const lifted = { ...shot, portrait: { ...pose, values: { slimFace: 38 } } }
  assert.equal(changesShape(lifted, shot), true)
  assert.equal(
    changesShape({ ...lifted, portrait: { ...lifted.portrait, values: { slimFace: 38, rosy: 75 } } }, lifted),
    false,
  )
  assert.equal(changesShape(shot, lifted), false)
  assert.equal(changesShape({ ...shot, portrait: { ...pose, bodies: { 0: { armsRight: 14 } } } }, shot), true)
  assert.equal(changesShape({ ...shot, portrait: { ...pose, people: { 1: { faceWidth: -8 } } } }, shot), true)
  assert.equal(
    changesShape(
      { ...shot, portrait: { ...lifted.portrait, people: { 0: { slimFace: 0 }, 1: { slimFace: 0 } } } },
      shot,
    ),
    false,
  )
  const brush = { x: 0.3, y: 0.6, r: 0.2, dx: 0.02, dy: 0 }
  const moved = { ...shot, warps: [brush] }
  assert.equal(changesShape(moved, shot), true)
  assert.equal(changesShape({ ...moved, warps: [brush, { ...brush, dx: 0 }] }, moved), false)
  assert.equal(changesShape({ ...moved, warps: [brush, brush] }, moved), true)
})

test('保护待命和预先暂停均不改变已修标识，显式启用后沿用历史人物蒙版', () => {
  const initial = blank()
  assert.equal(modified(initial), false)
  assert.equal(guardPaused(initial), false)
  const paused = toggleGuard(initial, false)
  assert.equal(guardPaused(paused), true)
  assert.equal(isManual(paused, 'guard'), true)
  assert.equal(modified(paused), false)
  assert.deepEqual(toggleGuard(paused, true), initial)
  const ready = withGuard(paused, 'semantic', matte, true)
  assert.equal(ready.guardPaused, undefined)
  assert.equal(isManual(ready, 'guard'), false)
  assert.equal(ready.guard?.enabled, true)
  assert.equal(ready.guard?.manual, true)
  assert.deepEqual(guardConfig(ready.guard!), { ...guardDefaults, quality: 'semantic' })
  const held = toggleGuard(ready, false)
  assert.equal(isManual(held, 'guard'), true)
  assert.equal(guardPaused(held), true)
  assert.equal(modified(held), false)
  assert.equal(held.guard?.automatic, undefined)
  assert.equal(toggleGuard(held, true).guard?.matte, matte)
  const painted = paintGuard(ready.guard!, { mode: 'add', points: [{ x: 0.5, y: 0.5, r: 0.4 }] }, true)
  assert.equal(painted.automatic, undefined)
  assert.ok(painted.freeze)
  assert.equal(ready.guard?.automatic, true)
})

test('只复用同图人物或语义分区，手绘衣物不冒充人物蒙版', () => {
  const initial = blank()
  assert.equal(guardSource(initial, 'matte', false, false), undefined)
  const manual = { ...initial, garment: { map, manual: true as const } }
  assert.equal(guardSource(manual, 'semantic', false, false), undefined)
  const seen = { ...initial, garment: { map } }
  assert.deepEqual(guardSource(seen, 'matte', false, false), { quality: 'semantic', map })
  assert.equal(guardSource(seen, 'matte', true, false)?.quality, 'matte')
  const prior: Edit = { ...initial, background: { ...backgroundDefaults, quality: 'semantic', matte } }
  assert.deepEqual(guardSource(prior, 'matte', true, true), { quality: 'semantic', matte })
  assert.deepEqual(recipeGuardSource(prior, 'matte', true, true), { quality: 'matte' })
  assert.deepEqual(recipeGuardSource(prior, 'matte', false, false), { quality: 'semantic', matte })
  assert.equal(guardMethod('matte', false, false), 'matte')
  assert.equal(guardMethod('matte', false, true), 'semantic')
  assert.equal(guardMethod('semantic', true, false), 'matte')
  assert.equal(guardMethod('semantic', true, true), 'semantic')
})
