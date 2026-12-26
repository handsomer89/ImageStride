import test from 'node:test'
import assert from 'node:assert/strict'
import { faceStyles, faceStylePatch } from '../../src/engine/portrait/facePresets.ts'
import { sculpt, supportedBody, supportedFace } from '../../src/engine/portrait/shape.ts'
import { changePortrait, selectPortrait, valuesFor } from '../../src/engine/portrait/settings.ts'
import {
  portraitDefaults,
  pairs,
  portraitKeys,
  shapeKeys,
  bodyKeys,
  legacyLinked,
  type PortraitKey,
  type PortraitPatch,
  type Body,
  type Point,
  type Shape,
} from '../../src/engine/portrait/types.ts'

class Pixels {
  width: number
  height: number
  data: Uint8ClampedArray
  constructor(w: number, h: number) {
    this.width = w
    this.height = h
    this.data = new Uint8ClampedArray(4 * w * h)
  }
}
Object.assign(globalThis, { ImageData: Pixels })

// Red and green encode source coordinates, so a rendered pixel tells us both
// direction and distance of an edit. No photographs or model downloads needed.
function grid(w = 248, h = 240) {
  const image = new ImageData(w, h)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      image.data.set([x, y, 120, 255], 4 * (x + y * w))
    }
  }
  return image
}
function displacement(image: ImageData, x: number, y: number) {
  const i = 4 * (y * image.width + x)
  return [x - image.data[i], y - image.data[i + 1]]
}

function points(n: number, values: Record<number, [number, number]>) {
  const result: Point[] = Array(n)
  for (const [i, [x, y]] of Object.entries(values)) result[Number(i)] = { x: x / 248, y: y / 240 }
  return result
}
const face = points(478, {
  10: [124, 38],
  152: [124, 214],
  234: [48, 114],
  454: [200, 114],
  127: [48, 94],
  356: [200, 94],
  93: [49, 126],
  323: [199, 126],
  21: [62, 66],
  251: [186, 66],
  70: [77, 72],
  107: [110, 72],
  105: [90, 64],
  52: [90, 72],
  300: [171, 72],
  336: [138, 72],
  334: [158, 64],
  282: [158, 72],
  468: [93, 94],
  473: [155, 94],
  145: [93, 99],
  159: [93, 90],
  374: [155, 99],
  386: [155, 90],
  6: [124, 110],
  2: [124, 142],
  0: [124, 154],
  13: [124, 159],
  14: [124, 164],
  17: [124, 171],
  132: [51, 149],
  361: [197, 149],
  172: [65, 182],
  397: [183, 182],
  33: [80, 94],
  133: [106, 94],
  263: [168, 94],
  362: [142, 94],
  1: [124, 131],
  98: [110, 137],
  327: [138, 137],
  61: [99, 163],
  291: [149, 163],
})
const pose = points(33, {
  7: [130, 15],
  8: [110, 15],
  11: [147, 45],
  12: [93, 45],
  13: [174, 83],
  14: [66, 83],
  15: [173, 114],
  16: [67, 114],
  23: [140, 114],
  24: [100, 114],
  25: [138, 161],
  26: [102, 161],
  27: [144, 218],
  28: [96, 218],
})
// A drag on a linked slider writes both sides. Preserve an explicit zero.
const subject = (points: Point[], edits: PortraitPatch = {}) => {
  const params = { ...portraitDefaults, ...edits }
  for (const key of portraitKeys) {
    const other = pairs[key]
    if (other && edits[key] !== undefined && edits[other] === undefined) params[other] = edits[key]
  }
  return { points, params }
}

test('all facial controls move the intended features and reverse at negative values', () => {
  const original = grid()
  const prior = original.data.slice()
  const probes: Record<Exclude<keyof Shape, `${string}Right`>, [number, number, number, number]> = {
    slimFace: [51, 149, 1, 0],
    temple: [48, 94, -1, 0],
    cheekbone: [49, 126, 1, 0],
    smallFace: [65, 128, 1, 0],
    vFace: [65, 182, 1, 0],
    faceWidth: [48, 114, -1, 0],
    foreheadWidth: [62, 66, -1, 0],
    philtrum: [124, 153, 0, 1],
    midFace: [124, 150, 0, 1],
    lowerFace: [124, 200, 0, 1],
    chinPoint: [99, 200, 1, 0],
    jawLength: [124, 205, 0, 1],
    browThickness: [90, 65, 0, -1],
    browDistance: [90, 68, 1, 0],
    browTilt: [77, 72, 0, 1],
    browArch: [90, 68, 0, -1],
    browHeight: [90, 68, 0, -1],
    irisSize: [89, 94, -1, 0],
    eyeHeight: [93, 89, 0, -1],
    eyeWidth: [84, 94, -1, 0],
    innerCorner: [106, 94, 1, 0],
    outerCorner: [80, 94, -1, 0],
    lowerLid: [93, 99, 0, 1],
    eyePosition: [93, 94, 0, -1],
    noseSize: [111, 124, -1, 0],
    nosePosition: [124, 123, 0, -1],
    noseShift: [124, 123, 1, 0],
    noseBridge: [118, 118, -1, 0],
    noseTip: [118, 131, -1, 0],
    mouthWidth: [99, 163, -1, 0],
    mouthPosition: [124, 163, 0, 1],
    mouthShift: [124, 163, 1, 0],
    gumCover: [114, 161, 0, 1],
    cupidBow: [124, 154, 0, -1],
    mouthTilt: [99, 163, 0, 1],
    upperLip: [124, 154, 0, -1],
    lowerLip: [124, 171, 0, 1],
    jaw: [65, 182, 1, 0],
    chin: [124, 214, 0, 1],
    forehead: [124, 38, 0, -1],
    eyeSize: [84, 94, -1, 0],
    eyeDistance: [93, 94, -1, 0],
    eyeTilt: [80, 94, 0, -1],
    noseWidth: [110, 137, 1, 0],
    noseLength: [124, 131, 0, 1],
    mouthSize: [99, 163, -1, 0],
    smile: [99, 163, 0, -1],
  }
  for (const [key, [x, y, dx, dy]] of Object.entries(probes)) {
    for (const sign of [-1, 1]) {
      const out = sculpt(original, [subject(face, { [key]: sign * 100 })], [])
      const [mx, my] = displacement(out, x, y)
      assert.ok((mx * dx + my * dy) * sign > 0, key)
      assert.deepEqual(displacement(out, 2, 2), [0, 0])
    }
  }
  assert.deepEqual(original.data, prior)
})

// Simulate saved edits from before the independent sliders existed. Do not
// spread the new defaults: an omitted right value differs from an explicit 0.
const legacy: Shape = {
  slimFace: 0,
  jaw: 0,
  chin: 0,
  forehead: 0,
  eyeSize: 0,
  eyeDistance: 0,
  eyeTilt: 0,
  noseWidth: 0,
  noseLength: 0,
  mouthSize: 0,
  smile: 0,
}

test('right-side overrides support explicit zero and negative adjustments while old edits remain linked', () => {
  const original = grid()
  const controls = [
    ['slimFace', 51, 197, 149, 0],
    ['jaw', 65, 183, 182, 0],
    ['eyeSize', 84, 164, 94, 0],
    ['eyeTilt', 80, 168, 94, 1],
  ] as const
  for (const [key, left, right, y, axis] of controls) {
    const render = (params: Shape) => sculpt(original, [{ points: face, params }], [])
    const linked = render({ ...legacy, [key]: 100 })
    const leftOnly = render({ ...legacy, [key]: 100, [key + 'Right']: 0 })
    const rightOnly = render({ ...legacy, [key + 'Right']: 100 })
    const reversed = render({ ...legacy, [key]: 100, [key + 'Right']: -100 })
    const leftShift = displacement(linked, left, y)[axis]
    const rightShift = displacement(linked, right, y)[axis]
    assert.ok(leftShift && rightShift, key)
    assert.equal(displacement(leftOnly, left, y)[axis], leftShift, key)
    assert.deepEqual(displacement(leftOnly, right, y), [0, 0], key)
    assert.equal(displacement(rightOnly, right, y)[axis], rightShift, key)
    assert.deepEqual(displacement(rightOnly, left, y), [0, 0], key)
    assert.equal(displacement(reversed, left, y)[axis], leftShift, key)
    assert.ok(displacement(reversed, right, y)[axis] * rightShift < 0, key)
  }
})

function mirror(image: ImageData) {
  const { width, height, data } = image
  const result = new ImageData(width, height)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const src = (y * width + x) * 4
      result.data.set(data.subarray(src, src + 4), (y * width + width - 1 - x) * 4)
    }
  }
  return result
}

test('mirroring keeps edits on the same landmarks, even on tilted faces with asymmetric settings', () => {
  const tilted = face.map((p) => ({
    x: 0.5 + 0.85 * (p.x - 0.5) - 0.23 * (p.y - 0.5),
    y: 0.5 + 0.23 * (p.x - 0.5) + 0.85 * (p.y - 0.5),
  }))
  const flip = (pts: Point[]) => pts.map((p) => ({ ...p, x: 1 - p.x }))
  const jaw = { slimFace: 92, slimFaceRight: 0, jaw: -60, jawRight: 83 }
  const eyes = { eyeSize: 0, eyeSizeRight: 100, eyeTilt: 80, eyeTiltRight: -63 }
  // Check both a coarser contour mesh and the denser mesh near eyes and lips.
  for (const settings of [
    jaw,
    eyes,
    { ...jaw, ...eyes, chin: 100, forehead: 90, smile: 65, noseLength: 80 },
  ]) {
    const src = grid(247, 238)
    const normal = sculpt(src, [subject(tilted, settings)], [])
    const reflected = sculpt(mirror(src), [subject(flip(tilted), settings)], [])
    const expected = mirror(normal)
    assert.notEqual(normal, src)
    assert.ok(reflected.data.every((v, i) => Math.abs(v - expected.data[i]) <= 1))
  }
})

test('torso, arm and leg widths follow the skeleton, keeping adjacent background fixed', () => {
  const original = grid()
  const probes: Record<Exclude<keyof Body, `${string}Right`>, [number, number, number, number]> = {
    slimBody: [143, 80, -1, 0],
    neckLength: [120, 45, 0, 1],
    neckWidth: [129, 39, -1, 0],
    shoulderLift: [147, 45, 0, -1],
    upperArm: [167, 60, -1, 1],
    forearm: [178, 99, -1, 0],
    waistLength: [127, 100, 0, 1],
    torsoLength: [120, 114, 0, 1],
    thigh: [147, 137, -1, 0],
    calf: [146, 187, -1, 0],
    thighLength: [138, 161, 0, 1],
    calfLength: [144, 218, 0, 1],
    waist: [143, 89, -1, 0],
    shoulders: [147, 45, -1, 0],
    arms: [167, 60, -1, 1],
    legs: [147, 137, -1, 0],
    legLength: [144, 218, 0, 1],
  }
  for (const [key, [x, y, dx, dy]] of Object.entries(probes)) {
    for (const sign of [-1, 1]) {
      const result = sculpt(original, [], [subject(pose, { [key]: sign * 100 })])
      const [mx, my] = displacement(result, x, y)
      assert.ok((mx * dx + my * dy) * sign > 0, key)
      assert.deepEqual(displacement(result, 120, 7), [0, 0])
      assert.deepEqual(displacement(result, 206, 91), [0, 0])
    }
  }
})

test('rotation is measured in image pixels, including non-square portrait frames', () => {
  const rotated = (points: Point[]) => points.map((p) => ({ x: 1 - p.y, y: p.x }))
  const image = grid(240, 248)
  const result = sculpt(image, [subject(rotated(face), { chin: 100, slimFace: 100 })], [])
  assert.ok(displacement(result, 26, 124)[0] < -4)
  assert.ok(displacement(result, 91, 51)[1] > 4)
  const longer = sculpt(image, [], [subject(rotated(pose), { legLength: 100 })])
  assert.ok(displacement(longer, 22, 144)[0] < -2)
})

test('maximum combined adjustments do not fold the synthetic coordinate grids', () => {
  const image = grid()
  const stride = image.width * 4
  for (const value of [-100, 100]) {
    const params = Object.fromEntries(Object.keys(portraitDefaults).map((key) => [key, value]))
    for (const out of [
      sculpt(image, [subject(face, params)], []),
      sculpt(image, [], [subject(pose, params)]),
    ]) {
      const d = out.data
      // Sample a four-pixel baseline so fractional shifts rounded to 8-bit
      // coordinates do not dominate the signed area of the local pixel grid.
      for (let y = 2; y < image.height - 2; y++) {
        for (let x = 2; x < image.width - 2; x++) {
          const i = (y * image.width + x) * 4
          const ux = d[i + 8] - d[i - 8],
            uy = d[i + 9] - d[i - 7]
          const vx = d[i + 2 * stride] - d[i - 2 * stride]
          const vy = d[i + 2 * stride + 1] - d[i - 2 * stride + 1]
          assert.ok(ux * vy - uy * vx >= 0)
        }
      }
    }
  }
})

test('inactive, invalid and unreliable inputs return the original, including occluded feet', () => {
  const original = grid()
  assert.equal(sculpt(original, [subject(face)], [subject(pose)]), original)
  assert.equal(sculpt(original, [subject([], { chin: 100 })], []), original)
  assert.equal(sculpt(original, [subject(face, { chin: NaN })], []), original)
  const wrong = face.slice()
  wrong[152] = { x: Number.NaN, y: 1 }
  assert.equal(sculpt(original, [subject(wrong, { chin: 100 })], []), original)
  const short = pose.slice()
  short[27] = { ...short[27], visibility: 0.4 }
  short[28] = { ...short[28], y: 1.1 }
  assert.equal(sculpt(original, [], [subject(short, { legLength: 100 })]), original)
  const upper = pose.slice(0, 23)
  assert.equal(sculpt(original, [], [subject(upper, { waist: 100 })]), original)
  assert.notEqual(sculpt(original, [], [subject(upper, { shoulders: 100 })]), original)
  const bent = pose.slice()
  bent[25] = { ...bent[25], x: 0.92 }
  bent[26] = { ...bent[26], x: 0.08 }
  assert.equal(sculpt(original, [], [subject(bent, { legLength: 100 })]), original)
})

test('overlapping people protect one another, leaving the opposite side editable', () => {
  const original = grid()
  const neighbour = face.map((p) => ({ x: 0.79 + (p.x - 0.5) * 0.46, y: 0.62 + (p.y - 0.5) * 0.46 }))
  const faces = sculpt(original, [subject(face, { slimFace: 100 }), subject(neighbour)], [])
  assert.deepEqual(displacement(faces, 197, 149), [0, 0])
  assert.ok(displacement(faces, 51, 149)[0] > 3)
  const bodies = sculpt(
    original,
    [],
    [subject(pose, { waist: 100 }), subject(pose.map((p) => ({ ...p, x: p.x + 0.2 })))],
  )
  assert.deepEqual(displacement(bodies, 143, 89), [0, 0])
  assert.ok(displacement(bodies, 97, 89)[0] > 1)
})

test('interpolation does not bleed hidden colour from transparent pixels', () => {
  const image = grid()
  for (let i = 0; i < image.data.length; i += 4) {
    const hidden = (i / 4) % 2 === 0
    image.data[i] = hidden ? 255 : 0
    image.data[i + 3] = hidden ? 0 : 255
  }
  const out = sculpt(image, [subject(face, { slimFace: 67 })], [])
  let partial = 0
  for (let i = 0; i < out.data.length; i += 4) {
    if (out.data[i + 3] > 0 && out.data[i + 3] < 255) {
      assert.equal(out.data[i], 0)
      partial++
    }
  }
  assert.ok(partial > 100)
})

test('面部与身形的所有可见参数都对应有效形变，左右拆分不跨越工具组', () => {
  assert.equal(new Set(portraitKeys).size, portraitKeys.length)
  assert.equal(shapeKeys.length, 71)
  assert.equal(bodyKeys.length, 23)
  for (const k of shapeKeys) assert.ok(supportedFace(face, 248, 240, k), k)
  for (const k of bodyKeys) assert.ok(supportedBody(pose, 248, 240, k), k)
  const closed = face.slice()
  closed[145] = closed[159]
  closed[13] = closed[14]
  assert.equal(supportedFace(closed, 248, 240, 'irisSize'), false)
  assert.equal(supportedFace(closed, 248, 240, 'irisSizeRight'), true)
  assert.equal(supportedFace(closed, 248, 240, 'gumCover'), false)
  const cropped = pose.slice()
  cropped[13] = { ...cropped[13], visibility: 0.28 }
  assert.equal(supportedBody(cropped, 248, 240, 'upperArmRight'), false)
  assert.equal(supportedBody(cropped, 248, 240, 'upperArm'), true)
  assert.equal(supportedBody(cropped, 248, 240, 'forearmRight'), false)
  for (const name of Object.keys(pairs) as PortraitKey[]) {
    assert.equal(bodyKeys.includes(name as keyof Body), bodyKeys.includes(pairs[name]! as keyof Body), name)
  }
})

test('旧版单人和手动参数在解锁后仍分别覆盖左右两侧，手动零值也受保护', () => {
  const landmarks = { faces: [face], bodies: [pose] }
  const person = { face: 0, body: 0 }
  for (const key of legacyLinked) {
    const right = pairs[key]!
    const body = bodyKeys.includes(key as keyof Body)
    const old = { landmarks, manual: [key], values: { [key]: 30 }, people: {}, bodies: {} }
    const overrides = { 0: { [key]: -20 } }
    const custom = { ...old, ...(body ? { bodies: overrides } : { people: overrides }) }
    const patch = { [key]: 48, [right]: 72 }
    assert.equal(valuesFor(old)[right], 30)
    const updated = changePortrait(custom, landmarks, patch, undefined, 'sync')!
    assert.equal(valuesFor(updated, person)[key], -20)
    assert.equal(valuesFor(updated, person)[right], -20)
    assert.equal(valuesFor(updated)[right], 72)
    const protectedTarget = changePortrait(old, landmarks, patch, undefined, 'protect')
    assert.equal(valuesFor(protectedTarget)[right], 30)
    assert.equal(
      valuesFor(changePortrait({ ...old, values: {} }, landmarks, patch, undefined, 'protect'))[right],
      0,
    )
    const solo = changePortrait(updated, landmarks, { [right]: 0 }, person)
    assert.equal(valuesFor(solo, person)[key], -20)
    assert.equal(valuesFor(solo, person)[right], 0)
    assert.equal(valuesFor(solo)[right], 72)
    assert.deepEqual(selectPortrait(old.values, [key], 50), { [key]: 15, [right]: 15 })
    assert.deepEqual(selectPortrait(updated.values, [key], 50), { [key]: 24 })
    const split = changePortrait(undefined, landmarks, { [key]: -15 })
    assert.equal(valuesFor(split)[right], 0)
    assert.equal(valuesFor(changePortrait(split, landmarks, patch, undefined, 'protect'))[right], 72)
    assert.deepEqual(old.values, { [key]: 30 })
  }
})

test('七款脸型预设使用各自的公开参数，可插值和排除不可见部位', () => {
  const available = new Set<PortraitKey>(shapeKeys)
  const start = { ...portraitDefaults, slimFace: 15, slimFaceRight: -3 }
  const selections = new Set<string>()
  for (const choice of faceStyles) {
    const off = faceStylePatch(choice, 0, start, available)
    const half = faceStylePatch(choice, 50, start, available)
    const full = faceStylePatch(choice, 100, start, available)
    const targets = Object.keys(full) as PortraitKey[]
    selections.add(JSON.stringify(full))
    assert.ok(targets.length >= 6, choice.name)
    for (const k of targets) {
      assert.ok(available.has(k))
      assert.equal(off[k], start[k])
      assert.equal(half[k], Math.round((start[k] + full[k]!) / 2))
      const right = pairs[k]
      if (right) assert.equal(full[k], full[right])
    }
    assert.deepEqual(faceStylePatch(choice, 100, start, new Set()), {})
  }
  assert.equal(selections.size, 7)
})

test('大腿长度推动膝与踝，小腿长度保留膝盖和大腿，弯曲姿态停止拉伸', () => {
  const source = grid()
  const top = sculpt(source, [], [subject(pose, { thighLength: 100 })])
  const bottom = sculpt(source, [], [subject(pose, { calfLength: 100 })])
  assert.ok(displacement(top, 138, 161)[1] > 1)
  assert.equal(displacement(bottom, 138, 161)[1], 0)
  assert.ok(displacement(bottom, 144, 218)[1] > 1)
  assert.deepEqual(displacement(bottom, 140, 120), [0, 0])
  const bent = pose.slice()
  bent[25] = { ...pose[25], x: 0.9 }
  bent[26] = { ...pose[26], x: 0.15 }
  assert.equal(sculpt(source, [], [subject(bent, { thighLength: 100, calfLength: 100 })]), source)
})

test('额头高度解除联动时，一格数值变化不应重新定位整块额头', () => {
  const src = grid()
  const prior = sculpt(src, [subject(face, { forehead: 90, foreheadRight: 90 })], [])
  const next = sculpt(src, [subject(face, { forehead: 90, foreheadRight: 91 })], [])
  assert.ok(prior.data.every((v, i) => Math.abs(v - next.data[i]) <= 1))
})
