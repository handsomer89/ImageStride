import assert from 'node:assert/strict'
import test from 'node:test'
import { blank } from '../../src/core/model.ts'
import {
  fillPatches,
  fillMissingFaces,
  initialRepair,
  keepLandmarks,
  pendingProtection,
  subjectIndex,
  selectedIndex,
  suggestedRepair,
  extendLandmarks,
} from '../../src/engine/portrait/subjects.ts'
import { repairFor, setRepair, clearRepair, type RepairPatch } from '../../src/engine/portrait/repair.ts'
import { pack } from '../../src/engine/masks/raster.ts'
import { changePortrait, subjects } from '../../src/engine/portrait/settings.ts'

const points = { faces: [[], []], bodies: [[]] }
const patch = (face: number): RepairPatch => ({
  x: 0,
  y: 0,
  w: 0.5,
  h: 0.5,
  map: pack(1, 1, 6, new Uint8Array(6)),
  face,
  count: 0,
})

test('选择绑定人物而不是列表位置，重新定位或撤销后不会把身体调节交给其他脸', () => {
  const selected = { body: 1 }
  assert.equal(subjectIndex([{ face: 0, body: 0 }, selected], selected), 1)
  assert.equal(subjectIndex([{ face: 0, body: 0 }, { face: 1 }, selected], selected), 2)
  assert.equal(
    subjectIndex(
      [
        { face: 0, body: 0 },
        { face: 1, body: 1 },
      ],
      selected,
    ),
    1,
  )
  assert.equal(subjectIndex([{ face: 0, body: 0 }, { face: 1 }], selected), -1)
  assert.equal(subjectIndex([{ face: 0, body: 0 }, { face: 1 }], { face: 2 }), -1)
})

test('补装面部或身体模型后只补齐空数组', () => {
  const fresh = { faces: [[]], bodies: [[], []] }
  const face = extendLandmarks({ faces: [], bodies: points.bodies }, fresh)
  assert.equal(face.faces, fresh.faces)
  assert.equal(face.bodies, points.bodies)
  assert.equal(extendLandmarks({ faces: points.faces, bodies: [] }, fresh).faces, points.faces)
  assert.equal(extendLandmarks(points, fresh).bodies, points.bodies)
})

function personAt(x: number, body = false) {
  const row = Array.from({ length: body ? 33 : 478 }, () => ({ x, y: 0.4 }))
  row[body ? 11 : 10].y -= 0.1
  row[body ? 12 : 152].y += 0.1
  return row
}

test('切换合照定位时跟随原来的人脸，排序改变、漏检和歧义都不借用别人', () => {
  const points = { faces: [personAt(0.2), personAt(0.7)], bodies: [] }
  const selected = { person: { face: 1 }, points }
  const index = (xs: number[]) => {
    const next = { faces: xs.map((x) => personAt(x)), bodies: [] }
    return selectedIndex(subjects(next, 1.5), selected, next, 1.5)
  }
  assert.equal(selectedIndex(subjects(points, 1.5), selected, points, 1.5), 1)
  assert.equal(index([0.7, 0.2, 0.5]), 0)
  assert.equal(index([0.12, 0.2, 0.69]), 2)
  assert.equal(index([0.2, 0.5]), -1)
  assert.equal(index([0.2, 0.7, 0.7]), -1)
  assert.equal(index([0.2, 0.68, 0.72]), -1)
  assert.equal(index([]), -1)
  const close = { faces: [personAt(0.65), personAt(0.7)], bodies: [] }
  const one = { faces: [personAt(0.652)], bodies: [] }
  assert.equal(selectedIndex(subjects(one, 1), { ...selected, points: close }, one, 1), -1)
})

test('补识别人脸只填旧照片中的空人脸，坐标、单人身体调整和手调零值原样保留', () => {
  const old = { faces: [], bodies: [personAt(0.7, true), personAt(0.2, true)] }
  const selected = { person: { body: 0 }, points: old }
  const edit = blank()
  edit.portrait = changePortrait(undefined, old, { waist: 38 }, selected.person)
  edit.portrait = changePortrait(edit.portrait, old, { waist: 0 })
  const before = structuredClone(edit)
  const fresh = { faces: [personAt(0.2), personAt(0.7)], bodies: [personAt(0.5, true)] }
  const after = fillMissingFaces(edit, fresh)
  const next = after.portrait!.landmarks
  assert.equal(next.bodies, old.bodies)
  assert.equal(next.faces, fresh.faces)
  assert.equal(after.portrait!.bodies, edit.portrait!.bodies)
  assert.equal(after.portrait!.manual, edit.portrait!.manual)
  assert.deepEqual(after.portrait!.bodies[0], { waist: 38 })
  assert.deepEqual(after.portrait!.manual, ['waist'])
  assert.deepEqual(after.portrait!.people, {})
  assert.equal(selectedIndex(subjects(next, 1), selected, next, 1), 1)
  assert.equal(fillMissingFaces(after, old), after)
  assert.throws(() => fillMissingFaces(edit, old), /已保留原有调整/)
  assert.deepEqual(edit, before)
})

test('首次祛瑕前临时勾选的痣保护随人脸移动，未匹配的勾选不交给同序号的新人', () => {
  const before = { faces: [personAt(0.2), personAt(0.7)], bodies: [] }
  const after = { faces: [personAt(0.7), personAt(0.9)], bodies: [] }
  const values = { null: false, 0: true, 1: false }
  assert.equal(pendingProtection(values, before, before, 1), values)
  assert.deepEqual(pendingProtection(values, before, after, 1), { null: false, 0: false })
  assert.deepEqual(values, { null: false, 0: true, 1: false })
})

test('首位单人祛瑕不锁定下一人，首选只作提示，保留经典、手调零和旧修补', () => {
  const edit = blank()
  assert.equal(suggestedRepair(edit, null, 'neural', true), 'neural')
  assert.equal(suggestedRepair(edit, 1, 'neural', false), undefined)
  assert.equal(suggestedRepair(edit, -1, 'neural', true), undefined)
  edit.portrait = changePortrait(undefined, points, { acne: 33, spots: 0 }, { face: 0 })
  edit.repair = setRepair(undefined, 0, { mode: 'neural', protect: false })
  edit.repair.patches = [patch(0)]
  const before = structuredClone(edit)
  assert.equal(suggestedRepair(edit, 0, 'hybrid', true), undefined)
  assert.equal(suggestedRepair(edit, 1, 'neural', true), 'neural')
  assert.equal(suggestedRepair(edit, 1, 'hybrid', true), 'hybrid')
  assert.equal(suggestedRepair(edit, 1, 'classic', true), undefined)
  assert.equal(suggestedRepair(edit, null, 'neural', true), undefined)
  assert.deepEqual(edit, before)
  const classic = { mode: 'classic' as const, protect: true }
  for (const who of [null, 1]) {
    const repair = setRepair(edit.repair, who, classic)
    assert.equal(suggestedRepair({ ...edit, repair }, 1, 'neural', true), undefined)
  }
  for (const person of [undefined, { face: 1 }]) {
    const portrait = changePortrait(edit.portrait, points, { spots: 0 }, person)
    assert.equal(suggestedRepair({ ...edit, portrait }, 1, 'neural', true), undefined)
  }
  const cached = { ...edit.repair, patches: [patch(0), patch(1)] }
  assert.equal(suggestedRepair({ ...edit, repair: cached }, 1, 'hybrid', true), undefined)
  const legacy = { ...classic, patches: [] }
  assert.equal(suggestedRepair({ ...edit, repair: legacy }, 1, 'neural', true), undefined)
})

test('单人保护和祛瑕方式独立，手动调零后切换模式不恢复默认值', () => {
  const edit = blank()
  edit.portrait = keepLandmarks(edit, points)
  assert.ok(initialRepair(edit, 0))
  edit.portrait.people[0] = { acne: 0, spots: 0 }
  assert.equal(initialRepair(edit, 0), false)
  assert.ok(initialRepair(edit, 1))
  const neural = { mode: 'neural' as const, protect: false }
  edit.repair = setRepair(undefined, 0, neural)
  assert.deepEqual(repairFor(edit.repair, 0), neural)
  assert.deepEqual(repairFor(edit.repair, 1), { mode: 'classic', protect: true })
  const hybrid = { mode: 'hybrid' as const, protect: true }
  const next = setRepair(edit.repair, null, hybrid)
  assert.deepEqual(repairFor(next, 0), neural)
  assert.deepEqual(repairFor(next, 1), hybrid)
  assert.deepEqual(repairFor(clearRepair(next, 0), 0), hybrid)
  assert.deepEqual(repairFor(clearRepair(next, null), 0), neural)
  assert.equal(repairFor(next, 0).protect, false)
  edit.portrait.manual = ['acne', 'spots']
  assert.equal(initialRepair(edit, null), false)
})

test('补算只请求缺失的面孔，单人失败不能沿用另一人结果', async () => {
  const existing = patch(0)
  const results = await fillPatches(points, [existing], undefined, async (_, i) => {
    assert.equal(i, 1)
    return patch(i)
  })
  assert.equal(results[0], existing)
  assert.equal(results[1].face, 1)
  await assert.rejects(
    fillPatches(points, [existing], 1, async () => null),
    /人脸太小/,
  )
  await assert.rejects(
    fillPatches(points, [], 0, async (_, i) => (i === 1 ? patch(1) : null)),
    /人脸太小/,
  )
  assert.deepEqual(await fillPatches(points, results, 0, async () => assert.fail()), results)
})
