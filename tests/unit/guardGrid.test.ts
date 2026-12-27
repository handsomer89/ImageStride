import assert from 'node:assert/strict'
import test from 'node:test'
import { portraitDefaults, type Point } from '../../src/engine/portrait/types.ts'
import { pack } from '../../src/engine/masks/raster.ts'
import { guardDefaults, reshape } from '../../src/engine/guard/index.ts'

class Pixels {
  width: number
  height: number
  data: Uint8ClampedArray
  constructor(w: number, h: number) {
    this.width = w
    this.height = h
    this.data = new Uint8ClampedArray(w * h * 4)
  }
}
Object.assign(globalThis, { ImageData: Pixels })
// Generate a wall and an opaque person independently. The complete, unoccluded
// grid is kept only for the oracle. reshape() receives a flattened photo.
function scene() {
  const width = 640,
    height = 800
  const input = new ImageData(width, height)
  const person = new ImageData(width, height)
  const base = new ImageData(width, height)
  function capsule(x: number, y: number, x0: number, y0: number, x1: number, y1: number, r: number) {
    const a = x - x0,
      b = y - y0,
      u = x1 - x0,
      v = y1 - y0
    const t = Math.max(0, Math.min(1, (a * u + b * v) / (u * u + v * v)))
    return (a - u * t) ** 2 + (b - v * t) ** 2 < r * r
  }
  const human = (x: number, y: number) => {
    const ax = Math.abs(x - 320)
    if ((ax / 83) ** 2 + ((y - 126) / 102) ** 2 < 1) return [216, 121, 80]
    if (ax < 36 && y >= 203 && y < 260) return [199, 112, 69]
    if (y >= 246 && y < 546 && ax < 102 + 11 * Math.cos((y - 243) / 63)) return [252, 121, 64]
    if (capsule(ax, y, 102, 273, 178, 426, 22)) return [201, 93, 41]
    if (capsule(ax, y, 178, 426, 196, 550, 16)) return [210, 91, 30]
    if (capsule(ax, y, 46, 535, 55, 720, 34)) return [182, 66, 55]
    if (capsule(ax, y, 55, 720, 59, 790, 28)) return [186, 91, 41]
  }
  for (let y = 0, i = 0; y < height; y++) {
    for (let x = 0; x < width; x++, i += 4) {
      const u = x + 0.5,
        v = y + 0.5
      const row = v % 38 < 3,
        col = u % 31 < 3
      const wall = col || row ? [38, 61, 82] : [164, 189, 211]
      const fg = human(u, v)
      if (fg) person.data.set([...fg, 255], i)
      const c = fg ?? wall
      input.data.set(c, i)
      input.data[i + 3] = 255
      base.data.set(wall, i)
      base.data[i + 3] = 255
    }
  }
  function selection(scale: number) {
    const w = width * scale,
      h = height * scale
    const matte = new Uint8Array(w * h)
    for (let y = 0, i = 0; y < h; y++)
      for (let x = 0; x < w; x++, i++) {
        const u = ((x + 0.5) * 640) / w,
          v = ((y + 0.5) * 800) / h
        matte[i] = human(u, v) ? 255 : 0
      }
    return { ...guardDefaults, matte: pack(w, h, 1, matte) }
  }
  const points = (n: number, arr: Record<number, [number, number]>): Point[] => {
    const p = Array<Point>(n)
    for (const [i, [x, y]] of Object.entries(arr)) p[Number(i)] = { x: x / 640, y: y / 800 }
    return p
  }
  const face = points(478, {
    10: [320, 24],
    152: [320, 228],
    234: [237, 127],
    454: [403, 127],
    132: [244, 155],
    361: [396, 155],
    172: [261, 192],
    397: [379, 192],
  })
  const pose = points(33, {
    7: [386, 110],
    8: [254, 110],
    11: [422, 273],
    12: [218, 273],
    13: [498, 426],
    14: [142, 426],
    15: [516, 550],
    16: [124, 550],
    23: [366, 525],
    24: [274, 525],
    25: [375, 720],
    26: [265, 720],
    27: [379, 790],
    28: [261, 790],
  })
  const settings = {
    ...portraitDefaults,
    slimFace: 92,
    slimFaceRight: 92,
    jaw: 45,
    jawRight: 45,
    shoulders: 66,
    shouldersRight: 66,
    slimBody: 90,
    waist: 86,
    arms: 90,
    armsRight: 90,
    legs: 75,
  }
  const faces = [{ points: face, params: settings }],
    bodies = [{ points: pose, params: settings }]
  return { input, person, base, faces, bodies, selection }
}

test('瘦脸、下颌、肩、腰、上臂与腿同时形变，保护门框且保持已知人物轮廓', () => {
  const { input, person, base, faces, bodies, selection } = scene()
  const plain = reshape(input, faces, bodies, [])
  const silhouette = reshape(person, faces, bodies, [])
  const oracle = new ImageData(input.width, input.height)
  for (let i = 0; i < input.data.length; i += 4) {
    const a = silhouette.data[i + 3] / 255
    for (let k = 0; k < 3; k++) oracle.data[i + k] = silhouette.data[i + k] * a + base.data[i + k] * (1 - a)
    oracle.data[i + 3] = 255
  }
  function errors(result: ImageData) {
    const diff = { still: 0, reveal: 0, edge: 0, person: 0, leak: 0, exposed: 0 }
    for (let i = 0; i < input.data.length; i += 4) {
      const a = person.data[i + 3],
        b = silhouette.data[i + 3]
      const area = b === 255 ? 'person' : b ? 'edge' : a ? 'reveal' : 'still'
      if (area === 'reveal') {
        diff.exposed++
        if (result.data[i] > result.data[i + 2]) diff.leak++
      }
      let peak = 0
      for (let k = 0; k < 4; k++) peak = Math.max(peak, Math.abs(result.data[i + k] - oracle.data[i + k]))
      if (peak > 1) diff[area]++
    }
    return diff
  }
  const before = errors(plain)
  const after = errors(reshape(input, faces, bodies, [], selection(1)))
  assert.ok(before.still > 10000 && before.reveal > 2000 && before.exposed > 10000)
  assert.equal(after.still, 0)
  assert.equal(after.person, 0)
  assert.equal(after.leak, 0)
  assert.ok(after.reveal < before.reveal * 0.1)
  assert.ok(after.edge < before.edge * 0.1)
  for (const scale of [0.5, 0.25]) {
    const low = errors(reshape(input, faces, bodies, [], selection(scale)))
    assert.ok(low.still < before.still * 0.07)
    assert.ok(low.reveal < before.reveal * 0.45)
    assert.ok(low.person < 200 && low.leak === 0)
  }
})
