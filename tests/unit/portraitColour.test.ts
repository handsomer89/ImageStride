import assert from 'node:assert/strict'
import test from 'node:test'
import { enhanceSkin } from '../../src/engine/portrait/skin.ts'
import { colourCorrections } from '../../src/engine/portrait/skinFinish/colour.ts'
import { encodeRepair, retouchSkin } from '../../src/engine/portrait/repair.ts'
import { changePortrait, valuesFor } from '../../src/engine/portrait/settings.ts'
import { portraitDefaults, skinColourKeys, type Point, type Skin } from '../../src/engine/portrait/types.ts'
import { parsePresetFile, serializePreset } from '../../src/core/presetFiles.ts'
import { blank, scaledPreset } from '../../src/core/model.ts'
import { extractStyle, fieldGroups } from '../../src/engine/matching/style.ts'

// Synthetic geometry and colour patches only. No photo or trained detector
// is used by these tests.
class TestImage {
  data: Uint8ClampedArray
  width: number
  height: number
  constructor(w: number, h: number) {
    this.width = w
    this.height = h
    this.data = new Uint8ClampedArray(w * h * 4)
  }
}
Object.assign(globalThis, { ImageData: TestImage })

function mesh(dx = 0): Point[] {
  const points = Array.from({ length: 478 }, () => ({ x: (128 + dx) / 256, y: 0.5 }))
  function ring(indices: number[], x: number, y: number, rx: number, ry: number, start = -Math.PI) {
    indices.forEach((id, i) => {
      const t = start + (2 * Math.PI * i) / indices.length
      points[id] = { x: (x + dx + rx * Math.cos(t)) / 256, y: (y + ry * Math.sin(t)) / 256 }
    })
  }
  ring(
    [10, 338, 297, 284, 389, 454, 361, 397, 379, 400, 152, 176, 150, 172, 132, 234, 162, 54, 67, 109],
    128,
    128,
    98,
    115,
    -Math.PI / 2,
  )
  ring([33, 160, 159, 158, 133, 153, 145, 144], 88, 102, 21, 9)
  ring([263, 387, 386, 385, 362, 380, 374, 373], 168, 102, 21, 9)
  ring([70, 63, 105, 66, 107, 55, 65, 52, 53, 46], 88, 80, 25, 6)
  ring([300, 293, 334, 296, 336, 285, 295, 282, 283, 276], 168, 80, 25, 6)
  ring([61, 40, 37, 0, 267, 270, 291, 321, 314, 17, 84, 91], 128, 181, 34, 14)
  ring([78, 80, 13, 310, 308, 318, 14, 88], 128, 181, 22, 7)
  ring([98, 5, 327, 326, 2, 97], 128, 143, 19, 10)
  points[6].y = 100 / 256
  return points
}

const full = { skinBalance: 100, skinRedness: 100, skinYellow: 100, skinLift: 100 }
const off = { skinBalance: 0, skinRedness: 0, skinYellow: 0, skinLift: 0 }
const run = (input: ImageData, params: Partial<Skin>, points = mesh()) =>
  enhanceSkin(input, [{ points, params }])
const light = ([r, g, b]: number[]) => 0.299 * r + 0.587 * g + 0.114 * b
const axis = ([r, g, b]: number[]) => [r - g, g - b]
function at(img: ImageData, x: number, y: number) {
  const i = (y * img.width + x) * 4
  return Array.from(img.data.subarray(i, i + 4))
}
function canvas(rgb: number[], scale = 1) {
  const img = new ImageData(256 * scale, 256 * scale)
  for (let i = 0; i < img.data.length; i += 4) {
    img.data[i] = rgb[0]
    img.data[i + 1] = rgb[1]
    img.data[i + 2] = rgb[2]
    img.data[i + 3] = 255
  }
  return img
}
function fill(img: ImageData, x: number, y: number, w: number, h: number, rgb: number[]) {
  for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) img.data.set(rgb, (j * img.width + i) * 4)
}

test('逐脸肤色默认值和旧记录保持不变，定位失败、极小面部与无可靠样点时旁路', () => {
  const image = canvas([197, 125, 91])
  assert.equal(run(image, off), image)
  const previous = { rosy: 21, frequency: 36, oilControl: 18 }
  assert.deepEqual(run(image, previous).data, run(image, { ...previous, ...off }).data)
  assert.equal(run(image, full, []), image)
  const tiny = mesh().map(({ x, y }) => ({ x: x * 0.13, y: y * 0.13 }))
  assert.deepEqual(run(image, full, tiny).data, image.data)
  for (const rgb of [
    [38, 38, 38],
    [42, 93, 232],
    [253, 253, 253],
    [196, 38, 20],
  ]) {
    const tile = canvas(rgb)
    assert.deepEqual(run(tile, full).data, tile.data)
  }
})

test('三个快捷方案只变动四项面部参数，红光和暖灯分别优先校正相应偏色', () => {
  const raw = canvas([193, 145, 118])
  fill(raw, 58, 126, 41, 41, [208, 118, 105])
  fill(raw, 166, 126, 42, 41, [207, 165, 88])
  fill(raw, 108, 33, 39, 31, [142, 98, 74])
  const [mild, red, warm] = colourCorrections.map(([, patch]) => {
    assert.deepEqual(Object.keys(patch), skinColourKeys)
    const out = run(raw, patch)
    assert.ok(light(at(out, 122, 44)) > light(at(raw, 122, 44)))
    assert.ok(Math.abs(light(at(out, 87, 55)) - light(at(raw, 87, 55))) < 2)
    return out
  })
  const redness = (img: ImageData) => axis(at(img, 78, 146))[0]
  const yellow = (img: ImageData) => axis(at(img, 179, 143))[1]
  assert.ok(redness(mild) < redness(raw) && redness(red) < redness(mild))
  assert.ok(yellow(mild) < yellow(raw) && yellow(warm) < yellow(mild))
  assert.ok(redness(red) < redness(warm) && yellow(warm) < yellow(red))
})

test('整脸偏红和偏黄独立衰减，色差调整保留亮度和非目标色轴', () => {
  for (const [key, rgb, c, minimum] of [
    ['skinRedness', [210, 120, 104], 0, 26],
    ['skinYellow', [205, 175, 96], 1, 22],
  ] as const) {
    const input = canvas([...rgb])
    const source = at(input, 80, 144)
    const weak = at(run(input, { [key]: 36 }), 80, 144)
    const strong = at(run(input, { [key]: 100 }), 80, 144)
    assert.ok(axis(weak)[c] < axis(source)[c])
    assert.ok(axis(strong)[c] < axis(weak)[c])
    assert.ok(axis(source)[c] - axis(strong)[c] >= minimum)
    assert.ok(Math.abs(axis(source)[1 - c] - axis(strong)[1 - c]) <= 1)
    assert.ok(Math.abs(light(strong) - light(source)) < 0.4)
    assert.deepEqual(at(input, 80, 144), source)
  }
})

test('在高感色噪和局部红光下压低色差，保留真实亮度纹理、阴影与高光', () => {
  const input = canvas([190, 150, 121])
  for (let y = 128; y < 164; y++)
    for (let x = 58; x < 105; x++) {
      const grain = (x + y) % 2 ? 4 : -4
      const chroma = x % 2 ? 7 : -7
      input.data.set([207 + grain + chroma, 135 + grain - chroma, 111 + grain + chroma], (y * 256 + x) * 4)
    }
  const original = input.data.slice()
  const output = run(input, { skinBalance: 100 })
  const red = (img: ImageData, x: number) => axis(at(img, x, 147))[0]
  const grain = (img: ImageData) => Math.abs(red(img, 78) - red(img, 79))
  assert.ok(grain(output) < 0.58 * grain(input))
  assert.ok(red(output, 78) + red(output, 79) < red(input, 78) + red(input, 79) - 24)
  for (let y = 128; y < 164; y++)
    for (let x = 58; x < 105; x++) {
      assert.ok(Math.abs(light(at(output, x, y)) - light(at(input, x, y))) < 0.4)
    }
  assert.deepEqual(input.data, original)
  assert.deepEqual(at(output, 176, 145), at(input, 176, 145))
})

test('叠加经典祛痘后不对已经修好的色斑反向补色', () => {
  const raw = canvas([194, 149, 121])
  fill(raw, 79, 141, 3, 3, [216, 129, 116])
  const corrected = run(raw, { acne: 100 })
  const combined = run(raw, { acne: 100, skinBalance: 100, skinRedness: 75 })
  const target = axis(at(raw, 70, 142))
  const repaired = axis(at(corrected, 80, 142))
  const result = axis(at(combined, 80, 142))
  assert.ok(Math.abs(repaired[0] - target[0]) < 5)
  assert.ok(
    Math.abs(result[0] - target[0]) <= Math.abs(repaired[0] - target[0]) + 1,
    '原肤色、祛痘后、附加肤色校正后 ' + JSON.stringify([target, repaired, result]),
  )
})

test('AI 和混合祛痘的补丁先合成，再按修补结果校正肤色', () => {
  const healed = canvas([194, 149, 121])
  const raw = canvas([194, 149, 121])
  fill(raw, 79, 141, 3, 3, [216, 129, 116])
  const before = raw.data.slice()
  const points = mesh()
  const confidence = new Uint8Array(256 * 256)
  for (let y = 141; y < 144; y++) confidence.fill(255, y * 256 + 79, y * 256 + 82)
  const patch = { face: 0, x: 0, y: 0, w: 1, h: 1, ...encodeRepair(raw, points, healed.data, confidence) }
  assert.equal(patch.count, 9)
  const params = { ...portraitDefaults, acne: 100 }
  for (const mode of ['neural', 'hybrid'] as const) {
    const repair = { mode, protect: true, patches: [patch] }
    const base = retouchSkin(raw, [{ params, points }], repair)
    const combined = retouchSkin(raw, [{ params: { ...params, ...full }, points }], repair)
    assert.deepEqual(combined.data, run(base, full).data)
    assert.deepEqual(base.data, healed.data)
    assert.deepEqual(raw.data, before)
  }
})

test('提亮按本人的受光校正，深浅肤色保留差异，纹理和高光不漂色', () => {
  for (const rgb of [
    [102, 68, 48],
    [210, 161, 134],
  ]) {
    const img = canvas(rgb)
    const dark = rgb.map((c) => c - 25)
    fill(img, 60, 125, 43, 38, dark)
    fill(img, 170, 125, 25, 30, [245, 224, 205])
    fill(
      img,
      76,
      131,
      2,
      20,
      dark.map((c) => c + 5),
    )
    const out = run(img, { skinLift: 85 })
    const gain = (x: number) => at(out, x, 141)[0] - at(img, x, 141)[0]
    assert.ok(gain(85) > gain(155))
    assert.ok(gain(85) <= 25)
    assert.ok(Math.abs(gain(76) - gain(85)) <= 1)
    assert.deepEqual(axis(at(img, 80, 140)), axis(at(out, 80, 140)))
    assert.deepEqual(at(out, 181, 140), at(img, 181, 140))
  }
})

test('保护眉眼、唇、鼻孔、痣、刘海、妆容、透明边缘与脸外相近颜色', () => {
  const input = canvas([199, 127, 96])
  for (const [x, y, rgb] of [
    [68, 133, [35, 21, 17]],
    [75, 136, [94, 48, 29]],
    [100, 42, [42, 37, 32]],
    [123, 44, [226, 43, 111]],
    [165, 130, [169, 123, 89, 128]],
    [176, 124, [139, 101, 77, 0]],
    [79, 140, [230, 35, 70]],
    [88, 143, [60, 86, 229]],
  ] as [number, number, number[]][])
    fill(input, x, y, 2, 2, rgb)
  const out = run(input, full)
  for (const [x, y] of [
    [88, 102],
    [170, 80],
    [128, 145],
    [128, 183],
    [104, 176],
    [68, 133],
    [75, 136],
    [100, 42],
    [123, 44],
    [165, 130],
    [176, 124],
    [79, 140],
    [88, 143],
    [19, 93],
  ]) {
    assert.deepEqual(at(out, x, y), at(input, x, y), 'protected ' + x + ',' + y)
  }
  assert.notDeepEqual(at(out, 182, 150), at(input, 182, 150))
})

test('两人不同肤色分别取样，单脸设置不越过相邻和重叠人脸', () => {
  const img = new ImageData(512, 256)
  fill(img, 0, 0, 256, 256, [205, 141, 110, 255])
  fill(img, 256, 0, 256, 256, [121, 70, 59, 255])
  const left = mesh().map(({ x, y }) => ({ x: x * 0.5, y }))
  const right = mesh().map(({ x, y }) => ({ x: 0.5 + x * 0.5, y }))
  const pair = enhanceSkin(img, [
    { points: left, params: full },
    { points: right, params: full },
  ])
  const single = enhanceSkin(img, [
    { points: left, params: full },
    { points: right, params: {} },
  ])
  assert.deepEqual(at(single, 80, 144), at(pair, 80, 144))
  assert.deepEqual(at(single, 336, 144), at(img, 336, 144))
  assert.deepEqual(at(pair, 336, 144), at(run(canvas([121, 70, 59]), full), 80, 144))
  const overlap = enhanceSkin(img, [
    { points: mesh(-45), params: full },
    { points: mesh(45), params: {} },
  ])
  assert.notDeepEqual(at(overlap, 109, 144), at(img, 109, 144))
  assert.deepEqual(at(overlap, 245, 144), at(img, 245, 144))
})

test('大图导出使用有上限的工作网格，与小图的均匀区和偏色区保持一致', () => {
  const sample = (s: number) => {
    const image = canvas([178, 136, 110], s)
    fill(image, 62 * s, 122 * s, 46 * s, 42 * s, [194, 115, 95])
    const out = run(image, { skinBalance: 44, skinRedness: 52, skinLift: 29 })
    return [
      [86, 142],
      [162, 143],
      [123, 52],
    ].map(([x, y]) => at(out, x * s, y * s))
  }
  const preview = sample(1),
    output = sample(5)
  preview.forEach((rgb, i) => rgb.forEach((c, j) => assert.ok(Math.abs(c - output[i][j]) <= 1)))
})

test('画面旋转与水平翻转后仍按人物坐标校正，轮廓不会偏移', () => {
  const raw = canvas([163, 112, 91])
  fill(raw, 61, 120, 40, 31, [204, 125, 104])
  fill(raw, 174, 128, 27, 36, [165, 134, 79])
  const corrected = run(raw, full)
  for (const rotate of [true, false]) {
    const input = canvas([0, 0, 0])
    const index = (x: number, y: number) => (rotate ? (x * 256 + 255 - y) * 4 : (y * 256 + 255 - x) * 4)
    for (let y = 0; y < 256; y++)
      for (let x = 0; x < 256; x++) {
        input.data.set(at(raw, x, y), index(x, y))
      }
    const coords = mesh().map(({ x, y }) => (rotate ? { x: 1 - y, y: x } : { x: 1 - x, y }))
    const output = run(input, full, coords)
    let peak = 0
    for (let y = 0; y < 256; y++)
      for (let x = 0; x < 256; x++) {
        const p = (y * 256 + x) * 4,
          q = index(x, y)
        for (let c = 0; c < 4; c++)
          peak = Math.max(peak, Math.abs(output.data[q + c] - corrected.data[p + c]))
      }
    assert.ok(peak <= 1, '旋转或翻转引入的最大通道偏差 ' + peak)
  }
})

test('四项数据支持全局、单人归零、重置与 ISLOOK 往返及强度缩放', () => {
  const marks = { faces: [mesh(), mesh(35)], bodies: [] }
  const base = changePortrait(undefined, marks, full)
  const single = changePortrait(base, marks, off, { face: 1 })
  const restored = changePortrait(single, marks, off, { face: 1 }, 'reset')
  const preset = { name: '室内校色', values: {}, portrait: full }
  assert.deepEqual(parsePresetFile('test.islook', serializePreset(preset)).preset, preset)
  const style = extractStyle({ ...blank(), portrait: single }, marks, 1, 1, false)
  assert.deepEqual(style.portrait, off)
  const fields = fieldGroups(style).flatMap((g) => g.entries.map((e) => e.key))
  for (const key of skinColourKeys) {
    assert.ok(fields.includes(key))
    assert.equal(portraitDefaults[key], 0)
    assert.equal(valuesFor(single, { face: 1 })[key], 0)
    assert.equal(valuesFor(single, { face: 0 })[key], 100)
    assert.equal(valuesFor(restored, { face: 1 })[key], 100)
    assert.equal(scaledPreset(preset, 50).portrait![key], 50)
    for (const n of [-1, 101]) assert.throws(() => serializePreset({ ...preset, portrait: { [key]: n } }))
  }
})
