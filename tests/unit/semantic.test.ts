import test from 'node:test'
import assert from 'node:assert/strict'
import { pack, unpack, transformMap } from '../../src/engine/masks/raster.ts'
import {
  applySemantic,
  defaultRegion,
  paintRegion,
  regionWeights,
  regionConfig,
  scaleRegions,
} from '../../src/engine/masks/semantic.ts'
import { paintMatte, backdropConfig, transformBackdrop } from '../../src/engine/masks/background.ts'
import { backgroundDefaults } from '../../src/engine/masks/backdrop.ts'
import { paint } from '../../src/engine/masks/brush.ts'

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

test('compact multi-channel rasters round trip, rotate and flip in pixel space', () => {
  const bytes = Uint8Array.from({ length: 3 * 5 * 6 }, (_, i) => i)
  const src = pack(3, 5, 6, bytes)
  assert.deepEqual(unpack(JSON.parse(JSON.stringify(src))), bytes)
  let mapped = src
  for (let i = 0; i < 4; i++) mapped = transformMap(mapped, true)
  assert.deepEqual(unpack(mapped), bytes)
  assert.deepEqual(unpack(transformMap(transformMap(src, false), false)), bytes)
  assert.throws(() => pack(1800, 5, 1, bytes))
  assert.throws(() => unpack({ ...src, w: 6 }))
})
test('independent face, clothing and background selections mix softly at a boundary', () => {
  // face, clothing, background, 75% hair/25% background
  const map = pack(4, 1, 2, new Uint8Array([18, 24, 1, 6, 255, 255, 255, 191]))
  assert.deepEqual([...regionWeights(map, 62)], [255, 255, 0, 191])
  assert.deepEqual([...regionWeights(map, 1)], [0, 0, 255, 64])
  assert.deepEqual([...regionWeights(map, 8 | 16)], [255, 255, 0, 0])
  const input = new ImageData(4, 1)
  for (let i = 0; i < 4; i++) input.data.set([80, 80, 80, 255], i * 4)
  const settings = { ...defaultRegion, exposure: 1, bits: 8 | 16 }
  const layer = { map, layers: [settings] }
  // Doubling 80 in linear light gives byte 111 after the sRGB transfer function.
  const out = applySemantic(input, layer)
  assert.deepEqual(
    [...out.data].filter((_, i) => !(i % 4)),
    [111, 111, 80, 80],
  )
  const inverted = applySemantic(input, { map, layers: [{ ...settings, invert: true }] })
  assert.deepEqual(
    [...inverted.data].filter((_, i) => !(i % 4)),
    [80, 80, 111, 111],
  )
  assert.equal(input.data[0], 80)
  const disabled = { map, layers: [{ ...settings, enabled: false }] }
  assert.equal(applySemantic(input, disabled), input)
  assert.notEqual(applySemantic(input, disabled, 0).data[0], 80)
  assert.equal(scaleRegions([settings], 30)?.[0].opacity, 30)
})
test('brush interpolates events, supports inverted selections, never leaks across photos', () => {
  const map = pack(64, 32, 2, new Uint8Array(64 * 32 * 2).fill(0))
  const stroke = {
    mode: 'add' as const,
    points: [
      { x: 0.1, y: 0.5, r: 0.08 },
      { x: 0.9, y: 0.5, r: 0.08 },
    ],
  }
  const mask = paint(new Uint8Array(64 * 32), 64, 32, stroke)
  for (let x = 6; x < 58; x++) assert.equal(mask[16 * 64 + x], 255)
  assert.equal(mask[0], 0)
  const edit = paintRegion({ map, layers: [{ ...defaultRegion, bits: 1, invert: true }] }, 0, stroke)
  assert.equal(unpack(edit.layers[0].custom!)[16 * 64 + 32], 0)
  assert.equal('custom' in regionConfig(edit.layers[0]), false)
  const source = {
    ...backgroundDefaults,
    matte: pack(64, 32, 1, new Uint8Array(2048)),
    quality: 'matte' as const,
  }
  const painted = paintMatte(source, stroke)
  assert.equal(unpack(source.matte)[16 * 64 + 32], 0)
  assert.equal(unpack(painted.matte)[16 * 64 + 32], 255)
  assert.equal('matte' in backdropConfig(painted), false)
  assert.equal(transformBackdrop(painted, true).angle, 90)
})
