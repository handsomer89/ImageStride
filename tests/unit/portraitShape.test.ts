import test from 'node:test'
import assert from 'node:assert/strict'
import { sculpt } from '../../src/engine/portrait/shape.ts'
import { portraitDefaults, type Body, type Point, type Shape } from '../../src/engine/portrait/types.ts'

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
const subject = (points: Point[], edits: Partial<Shape & Body> = {}) => ({
  points,
  params: { ...portraitDefaults, ...edits },
})

test('all facial controls move the intended features and reverse at negative values', () => {
  const original = grid()
  const prior = original.data.slice()
  const probes: Record<Exclude<keyof Shape, `${string}Right`>, [number, number, number, number]> = {
    slimFace: [51, 149, 1, 0],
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
  const probes: Record<keyof Body, [number, number, number, number]> = {
    slimBody: [143, 80, -1, 0],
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
