import assert from 'node:assert/strict'
import test from 'node:test'
import { blank, type Edit } from '../../src/core/model.ts'
import { guardDefaults } from '../../src/engine/guard/mask.ts'
import { pack } from '../../src/engine/masks/raster.ts'
import { liquify } from '../../src/engine/liquify.ts'
import { sculpt } from '../../src/engine/portrait/shape.ts'
import { transformPortrait, valuesFor } from '../../src/engine/portrait/settings.ts'
import { skinKeys, type Point, type PortraitEdit, type PortraitPatch } from '../../src/engine/portrait/types.ts'
import { renderCpu, unsupportedEdit, type SkinCache, type ManualWarpCache } from '../../src/engine/precision/cpu.ts'
import type { LinearSurface } from '../../src/engine/precision/surface.ts'
import { mesh } from '../fixtures/portrait.ts'

function portrait(values: PortraitPatch = {}): PortraitEdit {
  return { landmarks: { faces: [mesh()], bodies: [] }, values, people: {}, bodies: {}, manual: [] }
}

// Synthetic MediaPipe pose indices. The first pair of shoulders is at y=45,
// hips at 114, knees at 161 and ankles at 218 in the normalized 256² frame.
function pose() {
  const points = new Array<Point>(33)
  for (const [i, x, y] of [
    [7, 130, 15], [8, 110, 15], [11, 147, 45], [12, 93, 45], [13, 174, 83], [14, 66, 83],
    [15, 173, 114], [16, 67, 114], [23, 140, 114], [24, 100, 114],
    [25, 138, 161], [26, 102, 161], [27, 144, 218], [28, 96, 218],
  ]) points[i] = { x: x / 256, y: y / 256, visibility: 1 }
  return points
}

function grid(width = 256, height = 256): LinearSurface {
  const data = new Uint16Array(width * height * 3)
  for (let y = 0, p = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      data[p++] = x * 257
      data[p++] = y * 257
      data[p++] = 30000 + x
    }
  }
  return { data, width, height, scale: 1, transfer: 'srgb' }
}

function legacy(p: PortraitEdit, warps: Edit['warps']) {
  const src = new ImageData(256, 256)
  for (let y = 0; y < 256; y++)
    for (let x = 0; x < 256; x++) src.data.set([x, y, 120, 255], (y * 256 + x) * 4)
  const faces = p.landmarks.faces.map((points, face) => ({ points, params: valuesFor(p, { face }) }))
  const bodies = p.landmarks.bodies.map((points, body) => ({ points, params: valuesFor(p, { body }) }))
  return liquify(sculpt(src, faces, bodies), warps)
}

function checkGeometry(p: PortraitEdit, warps: Edit['warps'] = []) {
  const expected = legacy(p, warps)
  const result = renderCpu(grid(), { ...blank(), portrait: p, warps }, 0, 11)
  let max = 0, changed = 0, fractional = 0
  for (let i = 0; i < 256 * 256; i++) {
    for (let c = 0; c < 2; c++) {
      const v = result.data[3 * i + c]
      max = Math.max(max, Math.abs(v / 257 - expected.data[4 * i + c]))
      if (v % 257) fractional++
      if (v !== (c ? Math.floor(i / 256) : i % 256) * 257) changed++
    }
  }
  assert.ok(max <= (warps.length ? 1.01 : 0.51), String(max))
  assert.ok(changed > 100 && fractional > 100)
  return result
}

test('portrait RGB16 follows cheek, eye, iris, nose and mouth fields and keeps sub-byte motion', () => {
  const p = portrait({ slimFace: 65, eyeSize: 52, irisSize: 26, noseWidth: 43, mouthSize: 50, smile: 35 })
  const image = checkGeometry(p)
  for (const [x, y, radius] of [[38, 162, 9], [90, 102, 11], [128, 145, 11], [94, 180, 11]]) {
    let moved = false
    for (let v = y - radius; v <= y + radius; v++)
      for (let u = x - radius; u <= x + radius; u++) {
        const i = (v * 256 + u) * 3
        if (image.data[i] !== u * 257 || image.data[i + 1] !== v * 257) moved = true
      }
    assert.ok(moved, x + ',' + y)
  }
  const cheek = (162 * 256 + 38) * 3
  assert.ok(image.data[cheek + 2] < 30038)
})

test('individual overrides, explicit zero and inactive neighbours keep their original geometry', () => {
  const p = portrait({ forehead: 50 })
  p.people[0] = { foreheadRight: 0, slimFace: 90, slimFaceRight: 90 }
  p.landmarks.faces.push(mesh().map(q => ({ x: 0.8 + (q.x - 0.5) * 0.4, y: 0.63 + (q.y - 0.5) * 0.4 })))
  p.people[1] = { forehead: 0 }
  const result = checkGeometry(p)
  assert.equal(result.data[(162 * 256 + 218) * 3], 218 * 257)
  assert.ok(result.data[(162 * 256 + 38) * 3] < 38 * 257)
  assert.equal(valuesFor(p, { face: 0 }).foreheadRight, 0)
})

test('body and posture controls preserve side overrides and visibility gating', () => {
  const p = portrait({ slimBody: 18, arms: 31, waist: 70, shoulderLift: 47, thigh: 30, calf: 43, legLength: 72 })
  p.landmarks = { faces: [], bodies: [pose()] }
  p.bodies[0] = { armsRight: 0, upperArmRight: 71 }
  const image = checkGeometry(p)
  assert.notEqual(image.data[(89 * 256 + 100) * 3], 100 * 257)
  assert.notEqual(image.data[(218 * 256 + 144) * 3 + 1], 218 * 257)
  p.values = { legLength: 100 }
  p.bodies = {}
  p.landmarks.bodies[0][27].visibility = 0.2
  p.landmarks.bodies[0][28].visibility = 0.2
  const frame = grid()
  assert.deepEqual(renderCpu(frame, { ...blank(), portrait: p }, 0).data, frame.data)
})

test('manual liquify samples the already sculpted RGB16 surface, including a long cross-stripe drag', () => {
  const p = portrait({ slimFace: 92 })
  const frame = grid()
  const before = frame.data.slice()
  const first = renderCpu(frame, { ...blank(), portrait: p }, 0)
  const warps = [{ x: 38 / 256, y: 162 / 256, dx: 117 / 256, dy: -103 / 256, r: 31 / 256 }]
  const result = checkGeometry(p, warps)
  const a = (162 * 256 + 38) * 3, b = (59 * 256 + 155) * 3
  assert.deepEqual(result.data.slice(b, b + 3), first.data.slice(a, a + 3))
  assert.notEqual(result.data[b + 2], frame.data[a + 2])
  const combined = renderCpu(frame, { ...blank(), portrait: p, warps }, 0, 1)
  assert.deepEqual(combined, result)
  assert.deepEqual(frame.data, before)
})

test('RGB16 瘦脸复用调色底图，按当帧冻结，叠加手动液化不改写缓存', () => {
  const source = grid(128, 128)
  const slot: SkinCache = {}
  const check = (edit: Edit, input = source) => {
    const image = renderCpu(input, edit, 0, 17, slot)
    assert.deepEqual(image, renderCpu(input, edit, 0, 17))
    return image.data
  }
  const edit = { ...blank(), portrait: portrait({ slimFace: 18, rosy: 24 }) }
  edit.values.exposure = 0.4
  const first = check(edit)
  const base = slot.last!.result.data
  const before = base.slice()
  const changed = { ...edit, portrait: portrait({ slimFace: 80, rosy: 24 }) }
  assert.notDeepEqual(check(changed), first)
  assert.equal(slot.last!.result.data, base)
  const matte = pack(1, 1, 1, Uint8Array.of(255))
  assert.deepEqual(check({ ...changed, guard: { ...guardDefaults, matte, freeze: matte } }), base)
  assert.equal(slot.last!.result.data, base)
  check({ ...changed, warps: [{ x: 0.3, y: 0.6, r: 0.2, dx: 0.1, dy: 0 }] })
  assert.deepEqual(base, before)
  const miss = (next: Edit, input = source) => {
    const previous = slot.last!.result
    check(next, input)
    assert.notEqual(slot.last!.result, previous)
  }
  check(changed)
  const mirrored = { ...changed, mirror: true }
  miss(mirrored)
  const brighter = { ...mirrored, values: { ...edit.values, exposure: 1 } }
  miss(brighter)
  const sculpt = { ...brighter, portrait: portrait({ slimFace: 80 }) }
  miss(sculpt)
  miss(sculpt, { ...source, data: source.data.slice() })
})

test('mesh alignment is independent of stripe height on rotated, mirrored and cropped frames', () => {
  const p = portrait({ smallFace: 68, faceWidth: -20, faceWidthRight: 32 })
  const frame = grid(252, 249)
  const edit: Edit = {
    ...blank(), rotation: 1, mirror: true, crop: { x: 0.175, y: 0.08, w: 0.712, h: 0.86 },
    portrait: transformPortrait(p, q => ({ x: q.y, y: q.x })),
  }
  const full = renderCpu(frame, edit, 141, 256)
  assert.deepEqual(renderCpu(frame, edit, 141, 1), full)
  assert.deepEqual(renderCpu(frame, edit, 141, 17), full)
  assert.notDeepEqual(renderCpu(frame, { ...edit, portrait: undefined }, 141), full)
})

test('skin can accompany shape while unknown controls, missing subjects and invalid guard still fail', () => {
  const edit: Edit = { ...blank(), portrait: portrait({ slimFace: 30 }) }
  assert.equal(unsupportedEdit(edit), undefined)
  for (const key of skinKeys) {
    const p = portrait({ slimFace: 30 })
    p.people[0] = { [key]: 20 }
    assert.equal(unsupportedEdit({ ...edit, portrait: p }), undefined, key)
  }
  const bad = portrait({ slimFace: 30 })
  bad.people[0] = { futureShape: 15 } as PortraitPatch
  assert.equal(unsupportedEdit({ ...edit, portrait: bad }), 'portrait')
  bad.people = { 2: { chin: 16 } }
  assert.equal(unsupportedEdit({ ...edit, portrait: bad }), 'portrait')
  assert.equal(unsupportedEdit({ ...edit, portrait: portrait({ waist: 30 }) }), 'portrait')
  assert.equal(unsupportedEdit({ ...edit, repair: {} as Edit['repair'] }), 'repair')
  const guard = { enabled: true, strength: 100, manual: false } as NonNullable<Edit['guard']>
  assert.equal(unsupportedEdit({ ...edit, guard }), 'guard')
  assert.throws(() => renderCpu(grid(), { ...edit, guard }, 0), /guard/)
  assert.equal(unsupportedEdit({ ...edit, guard: { ...guard, enabled: false } }), undefined)
})

test('RGB16 preview increments only the same immutable source, parameters and grid; release, changed effects and reordering match full render', () => {
  const source = grid(157, 91)
  const frame = source.data.slice()
  const slot: ManualWarpCache = { limit: frame.byteLength * 2 }
  const initial = { ...blank(), rotation: 1, mirror: true } as Edit
  initial.values.exposure = 0.4
  const warps: Edit['warps'] = []
  let seed = 19
  const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32)
  const compare = (input: LinearSurface, edit: Edit, edge = 0, rows = 19) => {
    const got = renderCpu(input, edit, edge, rows, undefined, slot)
    assert.deepEqual(got, renderCpu(input, edit, edge, rows))
    return got
  }
  let base: Uint16Array | undefined, image: ReturnType<typeof compare> | undefined
  for (let i = 0; i < 36; i++) {
    warps.push({ x: .1 + random() * .8, y: .1 + random() * .8, dx: random() * .3 - .15,
      dy: random() * .3 - .15, r: .08 + random() * .1 })
    const result = compare(source, { ...initial, warps: warps.slice() })
    assert.ok(slot.entry)
    if (base) {
      assert.equal(slot.entry.base, base)
      assert.equal(result, image)
    }
    base = slot.entry.base
    image = result
  }
  const shortened = { ...initial, warps: warps.slice(0, 7) }
  const beforeUndo = image
  assert.notEqual(compare(source, shortened), beforeUndo)
  assert.equal(slot.entry?.base, base)
  compare(source, { ...shortened, warps: warps.slice(0, 10).reverse() })
  const changed = { ...shortened, values: { ...initial.values, exposure: -0.2 } }
  compare(source, changed)
  assert.notEqual(slot.entry?.base, base)
  const mask = pack(1, 1, 1, Uint8Array.of(255))
  const frozen = { ...shortened, guard: { ...guardDefaults, matte: mask, freeze: mask } }
  compare(source, frozen)
  assert.ok(slot.entry)
  const frozenBase = slot.entry?.base
  compare(source, { ...frozen, warps: warps.slice(0, 10) })
  assert.equal(slot.entry?.base, frozenBase)
  compare(source, { ...shortened, portrait: portrait({ slimFace: 23 }) })
  assert.equal(slot.entry, undefined)
  compare(source, { ...shortened, spots: [{ x: .5, y: .5, r: .04 }] })
  assert.equal(slot.entry, undefined)
  compare(source, { ...shortened, crop: { x: .1, y: .2, w: .8, h: .7 } })
  assert.equal(slot.entry, undefined)
  compare(source, shortened, 130)
  assert.equal(slot.entry, undefined)
  slot.limit = 0
  compare(source, shortened)
  assert.equal(slot.entry, undefined)
  slot.limit = frame.byteLength * 2
  compare(source, shortened)
  const previous = slot.entry?.base
  compare({ ...source, data: source.data.map(x => 65535 - x) }, shortened)
  assert.notEqual(slot.entry?.base, previous)
  assert.deepEqual(source.data, frame)
})
