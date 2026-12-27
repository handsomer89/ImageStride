import assert from 'node:assert/strict'
import test from 'node:test'
import graphs from '../../desktop/ai/abpn/index.cjs'
const { buildDetector, buildRepair, buildSmoothing } = graphs
import { standardize, retouch } from '../../desktop/ai/abpn/retouch.cjs'
import { retouchSkin, transformRepair } from '../../src/engine/portrait/repair.ts'
import { applyComplexion } from '../../src/engine/portrait/complexion.ts'
import { pack } from '../../src/engine/masks/raster.ts'
import { portraitDefaults } from '../../src/engine/portrait/types.ts'
import { sameEdit } from '../../src/core/equality.ts'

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

test('checkpoint adapter rejects unexpected input before attempting to construct an ONNX graph', () => {
  for (const fn of [buildDetector, buildRepair, buildSmoothing]) {
    assert.throws(() => fn(Buffer.from('invalid')))
    assert.throws(() => fn({ length: 227618450 }))
  }
})
test('detection resize uses planar normalized RGB and matches the input corners', () => {
  const x = standardize(
    new Uint8Array([0, 255, 0, 255, 128, 36, 50, 0, 127, 255, 0, 255, 255, 0, 255, 255]),
    2,
    2,
  )
  const n = 768 * 768
  assert.equal(x[0], -1)
  assert.equal(x[n], 1)
  assert.equal(x[n - 1], 1)
  assert.equal(x[2 * n - 1], -1)
  assert.equal(x[3 * n - 1], 1)
  assert.ok(Math.abs(x[767] - (128 / 127.5 - 1)) < 1e-5)
})
test('no detected area skips the repair graph entirely', async () => {
  const rgba = new Uint8ClampedArray(16 * 16 * 4).fill(127)
  const out = await retouch({
    width: 16,
    height: 16,
    rgba,
    detect: async () => new Float32Array(768 * 768),
    repair: () => assert.fail('unexpected tile'),
  })
  assert.equal(out.tiles, 0)
  assert.deepEqual(out.rgba, rgba)
})
test('U-Net overlap, threshold, sparse tiles, transparent pixels and right edge', async () => {
  const width = 768,
    height = 44
  const rgba = new Uint8ClampedArray(width * height * 4).fill(128)
  const prob = new Float32Array(768 * 768)
  prob[1] = 0.34
  prob[2] = 0.4
  prob[511] = 0.72
  prob[512] = 0.75
  prob[767] = 0.8
  rgba[4 * 767 + 3] = 0
  let n = 0
  const run = await retouch({
    width,
    height,
    rgba,
    detect: async () => prob,
    repair: async (input: Float32Array, mask: Float32Array) => {
      const offset = 32 * 576 + 32
      assert.equal(mask[0], 0)
      if (!n) {
        assert.equal(mask[offset + 1], 1)
        assert.ok(Math.abs(mask[offset + 2] - 0.6) < 1e-4)
        assert.equal(mask[offset + 512], 0)
      } else assert.equal(mask[offset - 1], 0)
      n++
      return new Float32Array(input.length).fill(1)
    },
  })
  assert.equal(n, 2)
  assert.equal(run.rgba[511 * 4], 255)
  assert.equal(run.rgba[512 * 4], 255)
  assert.equal(run.rgba[767 * 4], 128)
  assert.equal(run.rgba[1 * 4], 128)
  assert.equal(run.rgba[512 * 4 + 3], 128)
  assert.equal(rgba[511 * 4], 128)
})
test('learned correction respects per-person zero, optional mole guard and coordinate transforms', () => {
  const src = new ImageData(4, 1)
  src.data.fill(100)
  const faces = [{ points: [], params: { ...portraitDefaults, acne: 100, spots: 50 } }]
  const patch = {
    x: 0,
    y: 0,
    w: 1,
    h: 1,
    face: 0,
    count: 2,
    map: pack(
      4,
      1,
      6,
      new Uint8Array([
        148, 148, 168, 128, 128, 128, 128, 128, 128, 128, 128, 128, 255, 255, 255, 0, 255, 0, 255, 0, 0, 0,
        255, 0,
      ]),
    ),
  }
  const repair = { mode: 'neural' as const, protect: true, patches: [patch] }
  const out = retouchSkin(src, faces, repair)
  assert.deepEqual(
    [...out.data].filter((_, i) => i % 4 === 0),
    [120, 110, 100, 100],
  )
  assert.equal(retouchSkin(src, faces, { ...repair, protect: false }).data[8], 140)
  assert.equal(retouchSkin(src, [{ ...faces[0], params: portraitDefaults }], repair), src)
  const flip = transformRepair(repair, false)
  assert.equal(retouchSkin(src, faces, flip).data[12], 120)
  assert.equal(src.data[0], 100)
})
test('learned complexion maps preserve alpha, original and single-person overrides', () => {
  const input = new ImageData(2, 1)
  input.data.set([120, 120, 120, 255, 0, 0, 0, 0])
  const patch = {
    x: 0,
    y: 0,
    w: 1,
    h: 1,
    face: 0,
    count: 1,
    map: pack(2, 1, 3, new Uint8Array([180, 128, 128, 128, 128, 128])),
  }
  const e = { strength: 80, texture: 0, patches: [patch] }
  const out = applyComplexion(input, e)
  assert.ok(out.data[0] > 120)
  assert.equal(out.data[1], 120)
  assert.equal(out.data[7], 0)
  assert.equal(input.data[0], 120)
  assert.equal(applyComplexion(input, { ...e, people: { 0: { strength: 0, texture: 0 } } }), input)
  assert.equal(sameEdit(e, { ...e, people: undefined }), true)
  assert.equal(sameEdit(e, { ...e, texture: 20 }), false)
  assert.equal(sameEdit(e, JSON.parse(JSON.stringify(e))), true)
})
