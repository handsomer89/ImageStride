import assert from 'node:assert/strict'
import test from 'node:test'
import { measure, recommend } from '../../src/engine/culling.ts'

function photo(tone: (x: number, y: number) => number, alpha = 255) {
  const width = 96,
    height = 80
  const data = new Uint8ClampedArray(width * height * 4)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const v = tone(x, y)
      data.set([v, v, v, alpha], (y * width + x) * 4)
    }
  }
  return { width, height, data } as ImageData
}

test('exposure and detail checks flag clipped, underexposed and smooth images', () => {
  const dark = measure(photo(() => 5))!
  const bright = measure(photo(() => 253))!
  const smooth = measure(photo((x) => x + 64))!
  assert.deepEqual(dark.issues, ['偏暗', '暗部集中', '细节偏少'])
  assert.deepEqual(bright.issues, ['偏亮', '高光集中', '细节偏少'])
  assert.deepEqual(smooth.issues, ['细节偏少'])
  assert.ok(smooth.detail < 0.1)
  assert.ok(recommend([dark, bright, smooth]).every((r) => !r.suggested))
})

test('group similar frames despite slight exposure changes and prefer the clearer candidate', () => {
  const original = photo((x, y) => 70 + x + ((x + y) % 2) * 3)
  const before = original.data.slice()
  const clear = photo((x, y) => 72 + x + ((x + y) % 2) * 8)
  const different = photo((x, y) => 68 + y + ((x + y) % 2) * 9)
  const results = recommend([measure(original), measure(clear), measure(different)])
  assert.deepEqual(
    results.map((r) => r.group),
    [1, 1, 0],
  )
  assert.deepEqual(
    results.map((r) => r.suggested),
    [false, true, true],
  )
  assert.deepEqual(original.data, before)
})

test('missing, transparent or unreadable previews cannot become recommendations', () => {
  const empty = measure(photo(() => 128, 0))
  assert.equal(empty, null)
  assert.deepEqual(
    recommend([empty, null]).map((r) => r.suggested),
    [false, false],
  )
  assert.deepEqual(recommend([]), [])
})

test('identical files keep one stable recommendation, without altering their measurements', () => {
  const stats = measure(photo((x, y) => x + 66 + ((x + y) % 2) * 8))!
  const before = stats.grid.slice()
  const result = recommend([stats, stats, stats])
  assert.deepEqual(
    result.map((r) => r.suggested),
    [true, false, false],
  )
  assert.deepEqual(stats.grid, before)
})
