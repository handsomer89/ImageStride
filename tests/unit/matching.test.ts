import { strict as assert } from 'node:assert'
import test from 'node:test'
import { identify, prepare } from '../../desktop/ai/matching/index.cjs'
import {
  alignFive,
  alignment,
  alignedPixels,
  caution,
  faceArea,
} from '../../src/engine/matching/alignment.ts'
import {
  assess,
  recommended,
  selectedCandidate,
  similarity,
  type Candidate,
} from '../../src/engine/matching/rank.ts'
import { compareFace, descriptor } from '../../src/engine/matching/descriptor.ts'
import { transfer, type PatchBuilder } from '../../src/engine/matching/apply.ts'
import {
  extractStyle,
  fieldGroups,
  linkedPerson,
  type Field,
  type Style,
} from '../../src/engine/matching/style.ts'
import { blank, type Photo } from '../../src/core/model.ts'
import { setRepair, repairFor, type RepairPatch } from '../../src/engine/portrait/repair.ts'
import { keepLandmarks } from '../../src/engine/portrait/subjects.ts'
import { pack } from '../../src/engine/masks/raster.ts'
import type { Landmarks, Point } from '../../src/engine/portrait/types'

const canonical = [
  [38.2946, 51.6963],
  [73.5318, 51.5014],
  [56.0252, 71.7366],
  [41.5493, 92.3655],
  [70.7299, 92.2041],
].map(([x, y]) => ({ x, y }))
const identity = alignFive(canonical)!
const image = { width: 112, height: 112, data: new Uint8ClampedArray(112 * 112 * 4).fill(255) }
const signal = new AbortController().signal

test('五点相似变换可还原平移、缩放、旋转和镜像后的点位顺序', () => {
  const points = canonical.map(({ x, y }) => ({ x: 41 - y * 2, y: 12 + x * 2 }))
  const map = alignFive(points)!
  assert.ok(map.error < 1e-7)
  assert.ok(Math.abs(map.a) < 1e-7 && Math.abs(map.b + 0.5) < 1e-7)
  const mirror = alignFive([points[1], points[0], points[2], points[4], points[3]])!
  assert.ok(mirror.reflected)
  assert.ok(mirror.error < 1e-7)
  assert.equal(alignFive(canonical.map(() => ({ x: 0.1, y: 0.1 }))), undefined)
  assert.equal(alignFive([{ x: NaN, y: NaN }, ...canonical.slice(1)]), undefined)
  assert.equal(alignment([], 300, 300), undefined)
  const area = { x: 0.5, y: 0.5, size: 0.3 }
  assert.equal(caution(identity, area, 1, null), undefined)
  assert.equal(caution({ ...identity, eyeDistance: 14 }, area, 1, null), '脸部过小')
  assert.equal(caution({ ...identity, side: true }, area, 1, null), '侧脸角度大')
  assert.equal(caution(identity, area, 1, { x: 0, y: 0, w: 0.4, h: 0.4 }), '超出裁剪')
  assert.equal(caution(undefined, area, 1, { x: 0, y: 0, w: 0.4, h: 0.4 }), '超出裁剪')
})

test('SFace 输入 RGB 不重复归一化，透明、越界、无效输出均受保护', async () => {
  const data = image.data.slice()
  data.set([255, 15, 99, 255, 112, 33, 144, 0], 4 * (112 * 40 + 37))
  const aligned = alignedPixels({ ...image, data }, identity)
  const pixels = prepare(aligned, 112, 112)
  const k = 112 * 40 + 37,
    n = 112 * 112
  assert.deepEqual([pixels[k], pixels[k + n], pixels[k + 2 * n]], [255, 15, 99])
  assert.equal(pixels[k + 1], 0)
  assert.throws(() => prepare(data, 113, 112))
  assert.throws(() => prepare(data.subarray(1), 112, 112))
  const options = { rgba: data, width: 112, height: 112, tensor: (x: Float32Array) => x }
  const session = (result: Float32Array) => ({
    inputNames: ['data'],
    outputNames: ['fc1'],
    run: async () => ({ fc1: { data: result } }),
  })
  const values = new Float32Array(128).fill(3)
  const { embedding } = await identify({ ...options, session: session(values) })
  assert.ok(Math.abs(Math.hypot(...embedding) - 1) < 1e-6)
  assert.ok(values.every((v) => !v))
  for (const invalid of [new Float32Array(8), new Float32Array(128), new Float32Array(128).fill(NaN)]) {
    await assert.rejects(identify({ ...options, session: session(invalid) }))
  }
})

test('临时特征在成功、失败和取消路径上清空，候选记录只保留相似度', async () => {
  const out: Float32Array[] = [],
    crops: Uint8ClampedArray[] = []
  async function infer(input: Uint8ClampedArray) {
    const v = new Float32Array(128).fill(0.25)
    crops.push(input)
    out.push(v)
    return v
  }
  const score = await compareFace(new Float32Array(128).fill(0.5), image, identity, infer, signal)
  assert.ok(score > 0.99999)
  assert.equal(out.length, 2)
  await assert.rejects(
    descriptor(
      image,
      identity,
      async (input) => {
        if (out.length === 3) throw Error('GPU unavailable')
        return infer(input)
      },
      signal,
    ),
    /GPU unavailable/,
  )
  const c = new AbortController()
  await assert.rejects(
    descriptor(
      image,
      identity,
      async (input) => {
        c.abort()
        return infer(input)
      },
      c.signal,
    ),
    { name: 'AbortError' },
  )
  assert.equal(out.length, 4)
  assert.ok(out.every((row) => row.every((v) => v === 0)))
  assert.ok(crops.every((row) => row.every((v) => v === 0)))
  assert.throws(() => similarity(new Float32Array(128), new Float32Array(128)))
})

function candidate(index: number, score?: number): Candidate {
  return { index, area: { x: 0.25, y: 0.3, size: 0.25 }, score, avatar: '' }
}
test('高分、重复头像、低分、漏评和人工指定严格区分，每张最多一个人', () => {
  const candidates = [candidate(2, 0.21), candidate(5, 0.77)]
  const row = { id: 'album', candidates, ...assess(candidates) }
  assert.equal(row.best, 5)
  assert.deepEqual(recommended(row), { index: 5, manual: false })
  assert.equal(selectedCandidate(row), undefined)
  assert.equal(selectedCandidate(row, { index: 2, manual: false }), undefined)
  assert.equal(selectedCandidate(row, { index: 2, manual: true })?.index, 2)
  assert.equal(selectedCandidate(row, { index: 4, manual: true }), undefined)
  assert.equal(assess(candidates, '侧脸角度大').verdict, 'review')
  assert.equal(assess(candidates, undefined, true).verdict, 'manual')
  for (const group of [
    [candidate(1, 0.98), candidate(2, 0.78)],
    [candidate(1, 0.7), candidate(2, 0.62)],
    [candidate(1, 0.8), candidate(2)],
    [candidate(1, 0.58)],
    [{ ...candidate(1, 0.99), warning: '脸部过小' as const }],
    [candidate(1, NaN)],
  ]) {
    const result = { id: 'check', candidates: group, ...assess(group) }
    assert.equal(result.verdict, 'review')
    assert.equal(recommended(result), undefined)
    assert.equal(selectedCandidate(result, { index: 1, manual: false }), undefined)
  }
  assert.equal(assess([candidate(1, 0.21)]).verdict, 'different')
  assert.equal(assess([]).verdict, 'none')
})

function face(x: number) {
  const pts = Array.from({ length: 478 }, () => ({ x, y: 0.3 }))
  pts[10].y = 0.2
  pts[152].y = 0.4
  pts[234].x = x - 0.08
  pts[454].x = x + 0.08
  pts[132] = { x: x - 0.075, y: 0.35 }
  pts[361] = { x: x + 0.075, y: 0.35 }
  return pts
}
function body(x: number) {
  const b: Point[] = Array.from({ length: 33 }, () => ({ x, y: 0.3, visibility: 1 }))
  b[11] = { x: x + 0.11, y: 0.47 }
  b[12] = { x: x - 0.11, y: 0.47 }
  b[23] = { x: x + 0.08, y: 0.76 }
  b[24] = { x: x - 0.08, y: 0.76 }
  return b
}
function photo(): Photo {
  return {
    id: 'target',
    name: 'target.jpg',
    width: 1000,
    height: 1000,
    stars: 0,
    flag: false,
    thumb: '',
    exported: false,
    edit: blank(),
  }
}
function patch(face: number, planes = 6): RepairPatch {
  return {
    x: 0.05,
    y: 0.12,
    w: 0.32,
    h: 0.5,
    face,
    count: 1,
    map: pack(2, 2, planes, new Uint8Array(4 * planes).fill(128)),
  }
}
const learned = { mode: 'neural', protect: true } as const
const simple = { mode: 'classic', protect: true } as const
const none: PatchBuilder = async () => assert.fail('unexpected AI inference')
const selected = (style: Style) =>
  new Set<Field>(fieldGroups(style).flatMap((g) => g.entries.map((e) => e.key)))
const points: Landmarks = { faces: [face(0.25), face(0.75)], bodies: [body(0.75), body(0.25)] }

test('带入值只包含选中人物的参数，不携带源图局部数据或其他人物值', () => {
  const edit = blank()
  edit.portrait = keepLandmarks(edit, points)
  edit.portrait.values = { rosy: 25, slimFace: 12 }
  edit.portrait.people = { 0: { rosy: 0 }, 1: { teeth: 40 } }
  edit.portrait.bodies = { 1: { waist: 60 } }
  edit.individuals = [{ ...faceArea(points.faces[0], 1)!, smooth: 24, even: 0, brighten: 0 }]
  edit.repair = { ...setRepair(undefined, 0, learned), patches: [patch(0)] }
  edit.complexion = {
    strength: 0,
    texture: 40,
    people: { 0: { strength: 77, texture: 35 } },
    patches: [patch(0, 3)],
  }
  const own = extractStyle(edit, points, 0, 1, false)
  assert.equal(own.portrait.rosy, 0)
  assert.equal(own.portrait.slimFace, undefined)
  assert.equal(own.portrait.teeth, undefined)
  assert.equal(own.portrait.waist, 60)
  assert.equal(own.basic.smooth, 24)
  assert.deepEqual(own.tone, { strength: 77, texture: 35 })
  assert.deepEqual(own.repair, learned)
  assert.doesNotMatch(JSON.stringify(own), /landmarks|embedding|patches|payload|avatar/)
  assert.equal(extractStyle(edit, points, 0, 1, true).portrait.slimFace, 12)
  assert.deepEqual(linkedPerson(points, 0, 1), { face: 0, body: 1 })
  assert.deepEqual(linkedPerson({ ...points, bodies: [body(0.25), body(0.252)] }, 0, 1), { face: 0 })
})

test('只改指定的右侧人物，用目标图局部结果和骨架，保留其他人的设置', async () => {
  const target = photo()
  target.edit.portrait = keepLandmarks(target.edit, points)
  target.edit.portrait.people[0] = { acne: 82 }
  target.edit.repair = { ...setRepair(undefined, 0, { mode: 'hybrid', protect: false }), patches: [patch(0)] }
  target.edit.complexion = {
    strength: 35,
    texture: 12,
    people: { 0: { strength: 7, texture: 12 } },
    patches: [patch(0, 3)],
  }
  const before = structuredClone(target)
  const style = {
    portrait: { acne: 33, spots: 42, rosy: 15, slimFace: 29, waist: 22 },
    basic: { smooth: 25 },
    repair: learned,
    tone: { strength: 66, texture: 17 },
  }
  const calls: string[] = []
  const result = await transfer(
    target,
    points,
    1,
    style,
    selected(style),
    false,
    async (kind, index) => {
      assert.equal(index, 1)
      calls.push(kind)
      return { ...patch(1, kind === 'repair' ? 6 : 3), x: 0.6 }
    },
    signal,
  )
  const edit = result.edit!
  assert.deepEqual(calls, ['repair', 'tone'])
  assert.deepEqual(target, before)
  assert.deepEqual(edit.portrait?.people[0], { acne: 82 })
  assert.equal(edit.portrait?.people[1].acne, 33)
  assert.equal(edit.portrait?.people[1].slimFace, 29)
  assert.equal(edit.portrait?.bodies[0].waist, 22)
  assert.deepEqual(edit.portrait?.values, {})
  assert.equal(edit.individuals[0].x, 0.75)
  assert.equal(edit.repair?.patches[1].x, 0.6)
  assert.equal(edit.repair?.patches[0], target.edit.repair?.patches[0])
  assert.deepEqual(repairFor(edit.repair, 0), { mode: 'hybrid', protect: false })
  assert.deepEqual(repairFor(edit.repair, 1), learned)
  assert.deepEqual(repairFor(edit.repair, null), simple)
  assert.equal(edit.complexion?.strength, 35)
  assert.deepEqual(edit.complexion?.people?.[1], style.tone)
  assert.equal(edit.complexion?.people?.[0].strength, 7)
  assert.equal(edit.complexion?.patches[1].x, 0.6)
  assert.deepEqual(edit.values, target.edit.values)
  assert.equal(
    (await transfer({ ...target, edit }, points, 1, style, selected(style), false, none, signal)).edit,
    undefined,
  )
})

test('跨片保护全局和单人手改，关闭保护仅覆盖勾选值，目标无姿态时不移植骨架', async () => {
  const target = photo()
  target.edit.portrait = keepLandmarks(target.edit, { ...points, bodies: [] })
  target.edit.portrait.manual = ['rosy']
  target.edit.portrait.values = { rosy: 22 }
  target.edit.portrait.people[1] = { acne: 0 }
  target.edit.manual = ['smooth']
  const style = {
    portrait: { rosy: 80, acne: 20, teeth: 37, waist: 45 },
    basic: { smooth: 45 },
    repair: simple,
  }
  const kept = await transfer(
    target,
    target.edit.portrait.landmarks,
    1,
    style,
    selected(style),
    true,
    none,
    signal,
  )
  assert.deepEqual(kept.edit!.portrait!.people[1], { acne: 0, teeth: 37 })
  assert.equal(kept.edit!.individuals.length, 0)
  assert.ok(kept.issues.has('已保留手调') && kept.issues.has('姿态不可用'))
  const replaced = await transfer(target, points, 1, style, new Set(['rosy', 'acne']), false, none, signal)
  assert.deepEqual(replaced.edit!.portrait!.people[1], { acne: 20, rosy: 80 })
  assert.equal(replaced.edit!.portrait!.values.rosy, 22)
})

test('局部模型失败仅跳过对应人像组，取消时禁止提交临时数据', async () => {
  const target = photo()
  const style = {
    portrait: { acne: 65, spots: 77, textureKeep: 5, teeth: 15 },
    basic: {},
    repair: learned,
    tone: { strength: 43, texture: 10 },
  }
  const result = await transfer(target, points, 0, style, selected(style), true, async () => patch(1), signal)
  assert.deepEqual(result.edit!.portrait!.people[0], { teeth: 15 })
  assert.equal(result.edit?.repair, undefined)
  assert.equal(result.edit?.complexion, undefined)
  assert.ok(result.issues.has('祛瑕未完成') && result.issues.has('匀肤未完成'))
  const controller = new AbortController()
  await assert.rejects(
    transfer(
      target,
      points,
      0,
      style,
      selected(style),
      true,
      async () => {
        controller.abort()
        return patch(0)
      },
      controller.signal,
    ),
    { name: 'AbortError' },
  )
  assert.deepEqual(target.edit, blank())
})
