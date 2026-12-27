import test from 'node:test'
import assert from 'node:assert/strict'
import { pack, unpack } from '../../src/engine/masks/raster.ts'
import {
  applySemantic,
  defaultRegion,
  hasRegion,
  localRetouchKeys,
  naturalRegions,
  paintRegion,
  quickRegion,
  regionConfig,
  scaleRegions,
  transformSemantic,
  trimRetouch,
  hasRetouchArea,
  startPartialRegion,
  type RegionLayer,
} from '../../src/engine/masks/semantic.ts'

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

function frame(w: number, h: number, color: (x: number, y: number) => number[] | number) {
  const raw = new ImageData(w, h)
  for (let y = 0; y < h; y++)
    for (let x = 0, i = y * w * 4; x < w; x++, i += 4) {
      const c = color(x, y)
      if (typeof c === 'number') raw.data[i] = raw.data[i + 1] = raw.data[i + 2] = c
      else raw.data.set(c, i)
      raw.data[i + 3] = typeof c === 'number' ? 255 : (c[3] ?? 255)
    }
  return raw
}
function at(img: ImageData, x: number, y = 0) {
  const p = (img.width * y + x) * 4
  return Array.from(img.data.subarray(p, p + 4))
}
// 0 background, 1 hair, 2 body, 3 face, 4 clothing, 5 accessory
function regions(w: number, h: number, part: (x: number, y: number) => number) {
  const n = w * h
  const data = new Uint8Array(n * 2)
  for (let i = 0; i < n; i++) data[i] = part(i % w, Math.floor(i / w)) * 6
  data.fill(255, n)
  return pack(w, h, 2, data)
}
const hair = { ...defaultRegion, bits: 2, hairTexture: 100, hairGloss: 100 }
const body = { ...defaultRegion, bits: 4, bodySmooth: 100, bodyEven: 100, bodyBright: 100 }

test('自然方案复用同类选区，保留该层的调色、手绘范围、羽化和强度，不挤掉其他选区', () => {
  const [hairStyle, bodyStyle] = naturalRegions
  const first = quickRegion([defaultRegion], 0, hairStyle)!
  assert.equal(first.index, 0)
  assert.equal(first.layers.length, 1)
  assert.equal(first.layers[0].bits, 2)
  assert.ok(hasRegion(first.layers[0]))
  const original: RegionLayer = {
    ...first.layers[0],
    custom: pack(1, 1, 1, Uint8Array.of(200)),
    opacity: 64,
    feather: 5,
    exposure: 0.35,
    hairGloss: 0,
    enabled: false,
  }
  const second = quickRegion([original], 0, bodyStyle)!
  assert.equal(second.index, 1)
  assert.equal(second.layers.length, 2)
  assert.equal(second.layers[0], original)
  const third = quickRegion(second.layers, 1, hairStyle)!
  assert.deepEqual(third.layers[0], { ...original, ...hairStyle.values, enabled: true })
  assert.deepEqual(quickRegion(third.layers, 0, hairStyle), third)
  assert.equal(original.hairGloss, 0)
  const full = Array.from({ length: 8 }, () => ({ ...defaultRegion, temp: 6 }))
  assert.equal(quickRegion(full, 0, bodyStyle), undefined)
  assert.equal(quickRegion([body, ...full.slice(1)], 6, bodyStyle)!.index, 0)
})

test('无效果、已隐藏、反选后排除目标和零强度均可跳过。模板只存实际生效的局部参数', () => {
  const map = regions(20, 10, () => 2)
  const image = frame(20, 10, () => 120)
  for (const layer of [
    defaultRegion,
    { ...hair, bits: 4 },
    { ...body, enabled: false },
    { ...body, opacity: 0 },
    { ...hair, invert: true },
    { ...body, bits: 16 },
  ]) {
    assert.equal(hasRegion(layer), false)
    assert.equal(applySemantic(image, { map, layers: [layer] }), image)
  }
  for (const key of localRetouchKeys) assert.ok(hasRegion({ ...defaultRegion, [key]: 1 }))
  const painted = { ...body, hairGloss: 55, custom: pack(1, 1, 1, Uint8Array.of(129)) }
  assert.deepEqual(regionConfig(painted), body)
  assert.equal(trimRetouch(painted).custom, painted.custom)
  assert.equal(painted.hairGloss, 55)
  const half = scaleRegions([body], 50)!
  const full = applySemantic(image, { map, layers: [body] })
  const reduced = applySemantic(image, { map, layers: half })
  assert.equal(half[0].bodyBright, 100)
  assert.ok(Math.abs(at(reduced, 10, 5)[0] - (at(full, 10, 5)[0] + 120) / 2) <= 1)
  assert.ok(at(reduced, 10, 5)[0] > 130)
})

test('联动人物层按类别区分亮发和身体柔肤，面部、衣服、配饰、背景和部分透明像素保留原值', () => {
  const map = regions(150, 50, (x) => Math.floor(x / 25))
  const input = frame(150, 50, (x, y) => [83, 65, 43, y === 6 ? 127 : 255])
  const before = input.data.slice()
  const combined = applySemantic(input, { map, layers: [{ ...hair, ...body, bits: 62 }] })
  const split = applySemantic(input, { map, layers: [hair, body] })
  assert.deepEqual(combined.data, split.data)
  assert.deepEqual(input.data, before)
  for (let x = 0; x < 150; x++) {
    assert.deepEqual(at(combined, x, 6), at(input, x, 6))
    if (x < 25 || x >= 75) assert.deepEqual(at(combined, x, 9), at(input, x, 9))
  }
  assert.ok(at(combined, 40, 9)[0] > 83)
  assert.ok(at(combined, 60, 9)[0] > at(combined, 40, 9)[0])
  const inverted = applySemantic(input, { map, layers: [{ ...hair, ...body, bits: 63 ^ 6, invert: true }] })
  assert.deepEqual(inverted.data, split.data)
})

test('发丝质感增加条纹对比，光泽优先提亮受光发束，保留硬轮廓和黑白端点', () => {
  const map = regions(128, 24, () => 1)
  const input = frame(128, 24, (x) =>
    x < 8 ? 0 : x > 119 ? 255 : Math.round(59 + 17 * Math.cos((x * Math.PI) / 6)),
  )
  const structure = applySemantic(input, { map, layers: [{ ...hair, hairGloss: 0 }] })
  const gloss = applySemantic(input, { map, layers: [{ ...hair, hairTexture: 0 }] })
  const contrast = (v: ImageData) => at(v, 60)[0] - at(v, 66)[0]
  assert.ok(contrast(structure) > contrast(input) + 4)
  assert.ok(contrast(gloss) > contrast(input) + 4)
  assert.ok(at(gloss, 60)[0] > at(input, 60)[0])
  for (const out of [structure, gloss]) {
    for (const x of [0, 7, 120, 127]) assert.deepEqual(at(out, x), at(input, x))
    assert.ok(at(out, 60)[0] < at(input, 60)[0] + 20)
  }
})

test('身体磨皮减弱中频斑驳，保留细纹和高对比指节边界', () => {
  const w = 120,
    h = 62
  const map = regions(w, h, () => 2)
  const input = frame(w, h, (x, y) =>
    x === 12 ? 62 : 153 + Math.round(12 * Math.cos((x * Math.PI) / 5)) + (y % 2 ? 3 : -3),
  )
  const out = applySemantic(input, { map, layers: [{ ...body, bodyEven: 0, bodyBright: 0 }] })
  const contrast = (v: ImageData) => at(v, 60, 22)[0] - at(v, 65, 22)[0]
  assert.ok(contrast(out) < 0.75 * contrast(input))
  assert.ok(at(out, 60, 23)[0] - at(out, 60, 22)[0] >= 4)
  for (let x = 11; x <= 13; x++) assert.deepEqual(at(out, x, 30), at(input, x, 30))
})

test('身体匀肤单独减少色偏变化，不把肤色推向固定色相，不明显改变亮度', () => {
  const map = regions(96, 72, () => 2)
  for (const base of [
    [178, 129, 110],
    [98, 62, 39],
    [230, 194, 176],
  ]) {
    const input = frame(96, 72, (x) => {
      const d = x % 12 < 6 ? 1 : -1
      return [base[0] + 14 * d, base[1] - 7 * d, base[2]]
    })
    const out = applySemantic(input, { map, layers: [{ ...body, bodySmooth: 0, bodyBright: 0 }] })
    const lum = ([r, g, b]: number[]) => (77 * r + 150 * g + 29 * b) / 256
    const red = (v: ImageData) => at(v, 38, 30)[0] - at(v, 44, 30)[0]
    assert.ok(Math.abs(red(out)) < 0.4 * red(input))
    for (let x = 0; x < 96; x++) assert.ok(Math.abs(lum(at(input, x, 30)) - lum(at(out, x, 30))) < 1)
    const solid = frame(96, 72, () => base)
    assert.deepEqual(applySemantic(solid, { map, layers: [{ ...body, bodyBright: 0 }] }).data, solid.data)
  }
})

test('匀肤在手指高光处限制色度，不因红通道接近饱和而压暗原有亮度', () => {
  const map = regions(32, 32, () => 2)
  const input = frame(32, 32, (x, y) => (x === 16 && y === 16 ? [252, 216, 181] : [255, 193, 170]))
  const out = applySemantic(input, { map, layers: [{ ...defaultRegion, bits: 4, bodyEven: 100 }] })
  const lum = ([r, g, b]: number[]) => (77 * r + 150 * g + 29 * b) / 256
  assert.ok(at(out, 16, 16)[0] > 252)
  assert.ok(Math.abs(lum(at(input, 16, 16)) - lum(at(out, 16, 16))) < 1)
})

test('允许用笔刷补画漏识别处，阻挡明确的衣物和面部，羽化不会重新涂回擦除范围', () => {
  const map = regions(100, 64, (x) => (x < 25 ? 0 : x < 50 ? 2 : x < 75 ? 3 : 4))
  const input = frame(100, 64, () => 110)
  const custom = pack(100, 64, 1, new Uint8Array(6400).fill(255))
  const layers = [{ ...body, custom, feather: 100 }]
  const stroke = { mode: 'remove' as const, points: [{ x: 0.36, y: 0.5, r: 0.05 }] }
  const painted = paintRegion({ map, layers }, 0, stroke)
  const out = applySemantic(input, painted)
  assert.equal(unpack(custom)[3236], 255)
  assert.equal(unpack(painted.layers[0].custom!)[3236], 0)
  assert.deepEqual(at(out, 36, 32), at(input, 36, 32))
  assert.ok(at(out, 12, 32)[0] > 110)
  assert.ok(at(out, 44, 32)[0] > 110)
  for (let x = 50; x < 100; x++) assert.deepEqual(at(out, x, 32), at(input, x, 32))
})

test('从空白涂抹只改手绘范围，反选等价，选区预览排除邻接衣物', () => {
  const map = regions(100, 60, (x) => (x < 60 ? 2 : 4))
  const image = frame(100, 60, () => 130)
  for (const layer of [body, { ...body, bits: 63 ^ 4, invert: true }]) {
    assert.equal(hasRetouchArea(map, layer), true)
    const empty = startPartialRegion(map, layer)
    assert.equal(hasRetouchArea(map, empty), false)
    assert.deepEqual(applySemantic(image, { map, layers: [empty] }).data, image.data)
    const brushed = paintRegion({ map, layers: [empty] }, 0, {
      mode: 'add',
      points: [{ x: 0.58, y: 0.5, r: 0.18 }],
    })
    assert.equal(hasRetouchArea(map, brushed.layers[0]), true)
    for (const show of [-1, 0]) {
      const out = applySemantic(image, brushed, show)
      assert.deepEqual(at(out, 12, 30), at(image, 12, 30))
      assert.ok(at(out, 55, 30)[0] > 130)
      assert.deepEqual(at(out, 61, 30), at(image, 61, 30))
    }
  }
})

test('滚动窗口跨越多次累加回绕后保持旋转一致，不借用邻接衣物色彩', () => {
  const w = 193,
    h = 119
  const map = regions(w, h, (x, y) => (x < 40 || x > 175 || y < 10 ? 4 : y < 50 ? 1 : 2))
  function source(bg: number) {
    return frame(w, h, (x, y) =>
      x < 40 || x > 175 || y < 10 ? [bg, 0, 255 - bg] : [220 + (x % 12), 181 + (y % 8), 171 + ((x + y) % 5)],
    )
  }
  const original = source(255)
  const edit = { map, layers: [body, hair] }
  const out = applySemantic(original, edit)
  const alternate = applySemantic(source(0), edit)
  for (let y = 10; y < h; y++)
    for (let x = 40; x <= 175; x++) {
      const p = (w * y + x) * 4
      for (let c = 0; c < 4; c++) assert.equal(out.data[p + c], alternate.data[p + c])
    }
  const rotated = frame(h, w, (x, y) => at(original, y, h - 1 - x))
  const transformed = applySemantic(rotated, transformSemantic(edit, true))
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const from = (y * w + x) * 4,
        to = (x * h + h - 1 - y) * 4
      for (let c = 0; c < 4; c++) assert.equal(transformed.data[to + c], out.data[from + c])
    }
})
