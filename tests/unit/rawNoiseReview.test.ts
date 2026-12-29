import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { compileFunction } from 'node:vm'
import ts from 'typescript'
import { blank, type Photo } from '../../src/core/model.ts'
import { profilePixels, profileTable } from '../../src/engine/develop/profile.ts'

// Load the pure viewport math in isolation. No real photo, renderer, model
// worker or browser is needed to check orientation and pixel differences.
class Pixels {
  width: number
  height: number
  data: Uint8ClampedArray
  constructor(data: Uint8ClampedArray | number, width: number, height?: number) {
    this.width = typeof data === 'number' ? data : width
    this.height = typeof data === 'number' ? width : height!
    this.data = typeof data === 'number' ? new Uint8ClampedArray(this.width * this.height * 4) : data
  }
}
Object.assign(globalThis, { ImageData: Pixels })
const file = new URL('../../src/features/develop/NoiseReview.tsx', import.meta.url)
const compiled = ts.transpileModule(readFileSync(file, 'utf8'), {
  fileName: 'NoiseReview.tsx',
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022,
    jsx: ts.JsxEmit.ReactJSX,
  },
})
const review = {} as typeof import('../../src/features/develop/NoiseReview')
compileFunction(compiled.outputText, ['require', 'exports'])(() => ({}), review)

test('高光版裁片在旋转、镜像和边缘奇数选区下严格匹配原片坐标', () => {
  const width = 37,
    height = 25
  for (const rotation of [0, 1, 2, 3])
    for (const mirror of [false, true]) {
      const photo = { width, height, edit: { ...blank(), rotation, mirror } } as Photo
      const w = rotation % 2 ? height : width,
        h = rotation % 2 ? width : height
      for (const box of [
        { x: 0, y: 0, w, h },
        { x: 3, y: 1, w: 14, h: 7 },
        { x: w - 9, y: h - 11, w: 9, h: 11 },
      ]) {
        const crop = review.decodedCrop(photo, box)
        assert.equal(crop.w * crop.h, box.w * box.h)
        for (let y = 0; y < height; y++)
          for (let x = 0; x < width; x++) {
            let col = x,
              row = y
            for (let i = 0; i < rotation; i++) [col, row] = [(i % 2 ? width : height) - 1 - row, col]
            if (mirror) col = w - 1 - col
            const visible = col >= box.x && col < box.x + box.w && row >= box.y && row < box.y + box.h
            const decoded = x >= crop.x && x < crop.x + crop.w && y >= crop.y && y < crop.y + crop.h
            assert.equal(decoded, visible)
          }
      }
    }
})

test('100% 差异图使用与降噪前相同的影调像素，裁掉外扩后逐通道放大并保留 alpha', () => {
  const raw = new ImageData(9, 7)
  for (let p = 0; p < raw.data.length; p += 4) raw.data.set([41, 41, 41, 197], p)
  const profile = { kind: 'portrait', amount: 80 } as const
  const comparison = profilePixels(raw, profile)
  const pixels = profilePixels(raw, profile)
  const baseline = profileTable(profile)[41]
  assert.equal(comparison.data[0], baseline)
  assert.notEqual(baseline, 41)
  const box = { x: 30, y: 41, w: 3, h: 2 }
  const tile = { area: '', key: '', classic: false, comparison, pixels, offset: { x: 3, y: 2 } }
  const before = comparison.data.slice()
  assert.deepEqual([...review.residual(box, tile).data], Array(6).fill([0, 0, 0, 197]).flat())
  pixels.data.set([baseline + 6, baseline - 1, 155, 197], (2 * 9 + 3) * 4)
  pixels.data.set([baseline - 16, baseline + 40, 0, 197], (3 * 9 + 5) * 4)
  pixels.data.fill(200, 0, 9 * 4)
  for (const classic of [true, false]) {
    const diff = review.residual(box, { ...tile, classic }).data
    assert.deepEqual([...diff.slice(0, 4)], [24, 4, 255, 197])
    assert.deepEqual([...diff.slice(-4)], [64, 160, baseline * 4, 197])
  }
  assert.deepEqual(comparison.data, before)
  assert.equal(raw.data[0], 41)
})

test('100% 使用设备像素，200% 与并排显示缩小取样范围，中心取样不放大原图', () => {
  const source = { width: 6400, height: 4500, preview: {} as HTMLCanvasElement }
  const view = { width: 254, height: 180, dpr: 2 }
  for (const zoom of [1, 2]) {
    for (const side of [true, false]) {
      const rect = review.selection(source, view, zoom, side, null)
      assert.equal(rect.w * zoom, (side ? 121 : 254) * 2)
      assert.equal(rect.h * zoom, 360)
    }
  }
  const rect = review.selection(source, { width: 1200, height: 960, dpr: 3 }, 1, false, null)
  assert.equal(rect.w, 640)
  assert.equal(rect.h, 512)
})
