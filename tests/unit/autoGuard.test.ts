import assert from 'node:assert/strict'
import test from 'node:test'
import { blank, isManual, modified, type Edit } from '../../src/core/model.ts'
import {
  changesShape,
  guardMethod,
  guardPaused,
  guardSource,
  prepareGuard,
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

test('自动保护只在首选推理失败后尝试一次智能选区，记录实际来源且原算法仍可重试', async () => {
  for (const quality of ['matte', 'biref-lite', 'biref'] as const) {
    const source = { quality }
    const calls: string[] = []
    const options = { edit: blank(), automatic: true, segment: true }
    const result = await prepareGuard(source, options, async (method, existing) => {
      calls.push(method)
      assert.equal(existing, undefined)
      if (method === quality) throw Error('推理超时')
      return matte
    })
    assert.deepEqual(calls, [quality, 'semantic'])
    const edit = withGuard(options.edit, result.quality, result.matte, true)
    assert.equal(edit.guard?.quality, 'semantic')
    assert.equal(edit.guard?.automatic, true)
    assert.equal(options.edit.guard, undefined)
    const retried = await prepareGuard(source, { ...options, edit }, async method => {
      calls.push(method)
      return matte
    })
    assert.equal(retried.quality, quality)
    assert.deepEqual(calls, [quality, 'semantic', quality])
  }
})

test('未装分割模型时只借用同图智能选区或实际识别的衣物分区', async () => {
  const source = { quality: 'matte' as const }
  for (const edit of [{ ...blank(), semantic: { map, layers: [] } }, { ...blank(), garment: { map } }]) {
    const result = await prepareGuard(source, { edit, automatic: true, segment: false }, async (quality, prior) => {
      if (quality === 'matte') throw Error('本地模型运行失败')
      assert.equal(quality, 'semantic')
      assert.equal(prior, map)
      return matte
    })
    assert.deepEqual(result, { quality: 'semantic', matte })
  }
})

test('指定算法、旧保护、暂停、取消、手绘衣物或没有备用模型时均不自动切换', async () => {
  const initial = blank()
  const guarded = withGuard(initial, 'semantic', matte)
  const edited = { ...guarded, guard: { ...guarded.guard!, strength: 36, range: -23, manual: false, freeze: matte } }
  const original = structuredClone(edited)
  const timeout = Error('推理超时')
  const defaults = { edit: initial, automatic: true, segment: true, error: timeout }
  for (const options of [
    { ...defaults, automatic: false },
    { ...defaults, edit: edited },
    { ...defaults, edit: toggleGuard(initial, false) },
    { ...defaults, segment: false },
    { ...defaults, segment: false, edit: { ...initial, garment: { map, manual: true as const } } },
    { ...defaults, error: new DOMException('cancel', 'AbortError') },
    { ...defaults, error: Error('已取消') },
  ]) {
    const calls: string[] = []
    await assert.rejects(prepareGuard({ quality: 'matte' }, options, async quality => {
      calls.push(quality)
      throw options.error
    }), error => error === options.error)
    assert.deepEqual(calls, ['matte'])
  }
  assert.deepEqual(edited, original)
})

test('已有蒙版优先且无效时不静默覆盖，备用分离失败时不循环，下次可同图重试', async () => {
  const options = { edit: blank(), automatic: true, segment: true }
  const unexpected = async () => assert.fail('不应启动人物分离')
  const source = { quality: 'matte' as const, matte }
  assert.deepEqual(await prepareGuard(source, options, unexpected), source)
  for (const invalid of [pack(2, 2, 1, new Uint8Array(4)), map])
    await assert.rejects(prepareGuard({ ...source, matte: invalid }, options, unexpected), /现有选区/)
  const calls: string[] = []
  const failed = async (quality: string) => {
    calls.push(quality)
    throw Error(quality)
  }
  await assert.rejects(prepareGuard({ quality: 'matte' }, options, failed), /semantic/)
  assert.deepEqual(calls, ['matte', 'semantic'])
  await assert.rejects(prepareGuard({ quality: 'semantic' }, options, failed), /semantic/)
  assert.deepEqual(calls, ['matte', 'semantic', 'semantic'])
  const result = await prepareGuard({ quality: 'matte' }, options, async () => matte)
  assert.deepEqual(result, source)
})
