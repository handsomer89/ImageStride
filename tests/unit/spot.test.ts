import assert from 'node:assert/strict'
import test from 'node:test'
import { blank, transform, type Photo, type Spot } from '../../src/core/model.ts'
import { chooseSpot, planSpot, replaySpot } from '../../src/engine/healing/spot.ts'
import { heal } from '../../src/engine/healing/pixels.ts'
import { renderCpu } from '../../src/engine/precision/cpu.ts'
import { installImageData } from '../fixtures/imageData.ts'

installImageData()

function sample(level: (x: number, y: number) => number, width = 160, height = 128) {
  const image = new ImageData(width, height)
  for (let y = 0, i = 0; y < height; y++)
    for (let x = 0; x < width; x++, i += 4) {
      const n = level(x, y)
      image.data.set([n, n, n, 255], i)
    }
  return image
}
const at = (image: ImageData, x: number, y: number) => image.data[(y * image.width + x) * 4]
const point = (x: number, y: number) => ({ x: (x + .5) / 160, y: (y + .5) / 128 })
const target = { ...point(80, 64), r: 16 / 160 }
const noise = (x: number, y: number) => 158 + (((x * 37 ^ y * 83) * 71) % 23)
const texture = (x: number, y: number) => Math.hypot(x - 80, y - 64) <= 5 ? 20 : noise(x, y)

test('old spots keep the exact brush and interpolation, including after JSON and transformations', () => {
  const input = sample(texture)
  const expected = sample(texture)
  heal(expected, target)
  replaySpot(input, JSON.parse(JSON.stringify(target)))
  assert.deepEqual(input, expected)
  const edit = { ...blank(), spots: [target, { ...target, source: null }, { ...target, source: point(42, 50), tight: true }] }
  const photo = { edit, width: 160, height: 128 } as Photo
  const rotated = transform(photo, true)
  assert.ok(!('source' in rotated.spots[0]))
  assert.equal(rotated.spots[1].source, null)
  assert.equal(rotated.spots[2].tight, true)
  assert.deepEqual(rotated.spots[2].source, { x: 1 - point(42, 50).y, y: point(42, 50).x })
  assert.equal(rotated.spots[2].r * 128, 16)
  assert.equal(transform(photo, false).spots[2].source!.x, 1 - point(42, 50).x)
})

test('a small mark keeps surrounding texture, with no change outside the fitted footprint', () => {
  const input = sample(texture), baseline = input.data.slice()
  const stored = chooseSpot(input, target)
  assert.ok(stored.source && stored.r < target.r)
  assert.deepEqual(input.data, baseline)
  const image = sample(texture)
  replaySpot(input, stored)
  replaySpot(image, JSON.parse(JSON.stringify(stored)))
  assert.deepEqual(input, image)
  let mixed = 0
  for (let y = 0; y < 128; y++) for (let x = 0; x < 160; x++) {
    const d = Math.hypot(x - 80, y - 64)
    if (d >= stored.r * 160) assert.equal(at(input, x, y), texture(x, y))
    if (d < 4) {
      assert.ok(at(input, x, y) >= 130)
      mixed += Math.abs(at(input, x, y) - at(input, x + 1, y) - at(input, x, y + 1) + at(input, x + 1, y + 1))
    }
  }
  assert.ok(mixed > 100, 'not a separable row/column fill')
  const other = chooseSpot(input, target, [stored])
  assert.ok(other.source)
  assert.ok(Math.hypot((other.source.x - stored.source.x) * 160, (other.source.y - stored.source.y) * 128)
    >= 160 * (stored.r + other.r) - 1e-7)
})

test('a wide dark mark does not show through a broad feather', () => {
  const image = sample((x, y) => Math.hypot(x - 80, y - 64) <= 14 ? 30 : noise(x, y))
  const spot = chooseSpot(image, target)
  assert.ok(spot.tight)
  replaySpot(image, spot)
  assert.ok(at(image, 94, 64) > 135)
})

test('preserve a line crossing the brush and do not borrow a foreign colour', () => {
  for (const edge of [(x: number) => x === 83, (x: number) => x >= 83]) {
    const image = sample((x, y) => edge(x) ? 25 : Math.hypot(x - 80, y - 64) <= 2 ? 20 : 180 + (13*x+17*y)%9)
    const saved = chooseSpot(image, { ...target, r: 8 / 160 })
    replaySpot(image, saved)
    assert.ok(at(image, 80, 64) > 150)
    assert.ok(at(image, 83, 64) < 50)
  }
})

test('hidden RGB, subpixel displacement and a speck on the donor rim cannot leak through the correction field', () => {
  for (const dx of [-15, -15.5]) {
    const image = sample((x, y) => x === 61 && y === 64 ? 22 : 171)
    replaySpot(image, { ...target, r: 4 / 160, source: point(80 + dx, 64) })
    for (let x = 76; x <= 84; x++) assert.equal(at(image, x, 64), 171)
  }
  const image = sample(() => 171)
  image.data.set([255, 0, 0, 0], 4 * (64 * 160 + 60))
  image.data.set([12, 0, 0, 0], 4 * (64 * 160 + 81))
  const before = image.data.slice()
  replaySpot(image, { ...target, r: 5 / 160, source: point(60, 64) })
  assert.deepEqual(image.data, before)
  const empty = sample(() => 0)
  empty.data.fill(0)
  const none = chooseSpot(empty, target)
  assert.equal(none.source, null)
  replaySpot(empty, none)
  assert.ok(empty.data.every(n => !n))
})

test('search reads one bounded region, and quick preview agrees with full replay', () => {
  const original = sample(texture, 640, 480)
  const copy = sample(texture, 640, 480)
  const spot = { x: 80.5 / 640, y: 64.5 / 480, r: 10 / 640 }
  let reads = 0
  const canvas = { width: 640, height: 480, getContext: () => ({
    getImageData(x: number, y: number, w: number, h: number) {
      assert.ok(w <= 122 && h <= 122)
      reads++
      return sample((a, b) => at(original, x+a, y+b), w, h)
    },
  }) } as unknown as HTMLCanvasElement
  const record = planSpot(canvas, spot, [], (tile, x, y) => {
    for (let row = 0; row < tile.height; row++) {
      const begin = 4 * row * tile.width
      copy.data.set(tile.data.subarray(begin, begin + 4 * tile.width), 4 * ((row + y) * 640 + x))
    }
  })
  assert.equal(reads, 1)
  replaySpot(original, record)
  assert.deepEqual(original.data, copy.data)
  assert.ok(at(copy, 80, 64) > 130)
  assert.equal(planSpot(canvas, { ...spot, r: .5 / 640 }, []).r, .5 / 640)
})

test('RGB16 reads the chosen integer donor at original depth across CPU strips', () => {
  const stored: Spot = chooseSpot(sample(texture), target)
  assert.ok(stored.source)
  const data = Uint16Array.from({ length: 160 * 128 * 3 }, (_, i) =>
    texture(Math.floor(i / 3) % 160, Math.floor(i / 480)) * 257 + (i % 127))
  const original = data.slice()
  const input = { data, width: 160, height: 128, transfer: 'srgb' as const, scale: 1 as const }
  const edit = { ...blank(), spots: [stored] }
  const full = renderCpu(input, edit, 0, 64)
  assert.deepEqual(full, renderCpu(input, edit, 0, 3))
  const expected = renderCpu(input, blank(), 0)
  replaySpot(expected, stored)
  assert.deepEqual(full, expected)
  const i = (64 * 160 + 80) * 3
  assert.ok(full.data[i] > 130 * 257 && full.data.subarray(i, i + 3).some(n => n % 257))
  assert.deepEqual(original, data)
})

test('a faint speck hidden in the proxy does not replace a mole with another mark', () => {
  // The persisted donor lies on matching grain. The native input reveals
  // a small dark or bright outlier that passes the broad colour tolerance.
  const spot = { ...target, r: 10 / 160, source: point(40, 64) }
  for (const mark of [128, 210]) {
    const input = sample((x, y) => x === 40 && y === 64 ? mark : noise(x, y))
    const reference = sample(noise)
    replaySpot(input, spot)
    replaySpot(reference, spot)
    assert.equal(at(input, 40, 64), mark)
    assert.ok(Math.abs(at(input, 80, 64) - at(reference, 80, 64)) < 17)
    for (let x = 74; x < 87; x++) if (x !== 80)
      assert.equal(at(input, x, 64), at(reference, x, 64))
    const high = Uint16Array.from({ length: 160 * 128 * 3 }, (_, i) => {
      const x = Math.floor(i / 3) % 160, y = Math.floor(i / 480)
      return (x === 40 && y === 64 ? mark : noise(x, y)) * 257 + (i % 127)
    })
    replaySpot({ data: high, width: 160, height: 128 }, spot)
    const center = high[(64 * 160 + 80) * 3]
    assert.ok(Math.abs(center / 257 - at(input, 80, 64)) < 2)
    assert.notEqual(center % 257, 0)
  }
})
