import assert from 'node:assert/strict'
import test from 'node:test'
import { blank } from '../../src/core/model.ts'
import {
  fillPatches,
  initialRepair,
  keepLandmarks,
  subjectIndex,
  extendLandmarks,
} from '../../src/engine/portrait/subjects.ts'
import { repairFor, setRepair, clearRepair, type RepairPatch } from '../../src/engine/portrait/repair.ts'
import { pack } from '../../src/engine/masks/raster.ts'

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
