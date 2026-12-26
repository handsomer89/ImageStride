import assert from 'node:assert/strict'
import test from 'node:test'
import { enhanceSkin } from '../../src/engine/portrait/skin.ts'
import { retouchSkin } from '../../src/engine/portrait/repair.ts'
import { changePortrait, valuesFor } from '../../src/engine/portrait/settings.ts'
import { finishKeys, portraitDefaults, type Point, type Skin } from '../../src/engine/portrait/types.ts'
import { parsePresetFile, serializePreset } from '../../src/core/presetFiles.ts'
import { blank, scaledPreset } from '../../src/core/model.ts'
import { extractStyle, fieldGroups } from '../../src/engine/matching/style.ts'

class Frame {
  width: number
  height: number
  data: Uint8ClampedArray
  constructor(width: number, height: number) {
    this.width = width
    this.height = height
    this.data = new Uint8ClampedArray(width * height * 4)
  }
}
Object.assign(globalThis, { ImageData: Frame })

// Geometry only. The tests do not read any photos or model files.
function mesh(offset = 0) {
  const p: Point[] = Array.from({ length: 478 }, () => ({ x: 0.5 + offset / 256, y: 0.5 }))
  function at(index: number, x: number, y: number) {
    p[index] = { x: (x + offset) / 256, y: y / 256 }
  }
  function ring(indices: number[], cx: number, cy: number, rx: number, ry: number, start = -Math.PI) {
    for (const [i, id] of indices.entries()) {
      const t = start + (2 * Math.PI * i) / indices.length
      at(id, cx + rx * Math.cos(t), cy + ry * Math.sin(t))
    }
  }
  ring(
    [10, 338, 297, 284, 389, 454, 361, 397, 379, 400, 152, 176, 150, 172, 132, 234, 162, 54, 67, 109],
    128,
    128,
    94,
    112,
    -Math.PI / 2,
  )
  ring([33, 160, 159, 158, 133, 153, 145, 144], 88, 102, 21, 10)
  ring([263, 387, 386, 385, 362, 380, 374, 373], 168, 102, -21, 10)
  ring([70, 63, 105, 66, 107, 55, 65, 52, 53, 46], 88, 79, 25, 7)
  ring([300, 293, 334, 296, 336, 285, 295, 282, 283, 276], 168, 79, -25, 7)
  at(468, 88, 102)
  at(473, 168, 102)
  ring([469, 470, 471, 472], 88, 102, 8, 8)
  ring([474, 475, 476, 477], 168, 102, 8, 8)
  ring([61, 40, 37, 0, 267, 270, 291, 321, 314, 17, 84, 91], 128, 180, 36, 17)
  ring([78, 80, 13, 310, 308, 318, 14, 88], 128, 180, 23, 7)
  for (const [i, x, y] of [
    [98, 111, 145],
    [5, 128, 124],
    [327, 145, 145],
    [326, 142, 152],
    [2, 128, 155],
    [97, 114, 152],
    [1, 128, 142],
    [45, 123, 130],
    [48, 119, 139],
    [278, 137, 139],
    [275, 133, 130],
  ])
    at(i, x, y)
  return p
}
const pixel = (image: ImageData, x: number, y: number) => {
  const i = 4 * (y * image.width + x)
  return Array.from(image.data.subarray(i, i + 4))
}
function paint(image: ImageData, x: number, y: number, rgb: number[], w = 1, h = 1) {
  for (let v = 0; v < h; v++)
    for (let u = 0; u < w; u++) image.data.set(rgb, 4 * ((v + y) * image.width + x + u))
}
function tile() {
  const image = new ImageData(256, 256)
  paint(image, 0, 0, [198, 148, 121, 255], 256, 256)
  return image
}
const all = Object.fromEntries(finishKeys.map((key) => [key, 100]))
const run = (img: ImageData, params: Partial<Skin>, points = mesh()) => enhanceSkin(img, [{ points, params }])

test('人像细分项默认精确旁路，缺失人脸、透明和相邻人物不参与修饰', () => {
  const image = tile()
  const off = Object.fromEntries(finishKeys.map((k) => [k, 0]))
  for (const k of finishKeys) assert.equal(portraitDefaults[k], 0)
  assert.equal(run(image, off), image)
  assert.equal(run(image, all, []), image)
  assert.equal(run(image, all, mesh(320)), image)
  const legacy = { eyesLight: 53, teeth: 51, frequency: 55, rosy: 30, acne: 70 }
  assert.deepEqual(run(image, legacy).data, run(image, { ...off, ...legacy }).data)
  paint(image, 123, 38, [242, 233, 216, 0], 9, 12)
  paint(image, 100, 160, [201, 111, 104, 99], 39, 39)
  const before = image.data.slice()
  const out = run(image, all)
  for (let i = 0; i < out.data.length; i += 4) {
    if (image.data[i + 3] < 255) assert.deepEqual(out.data.subarray(i, i + 4), image.data.subarray(i, i + 4))
    assert.equal(out.data[i + 3], image.data[i + 3])
  }
  assert.deepEqual(before, image.data)
  const left = { points: mesh(-36), params: all }
  const right = { points: mesh(36), params: {} }
  const group = enhanceSkin(image, [left, right])
  assert.deepEqual(group.data, enhanceSkin(image, [right, left]).data)
  for (let y = 72; y < 184; y++)
    for (let x = 106; x < 201; x++) assert.deepEqual(pixel(group, x, y), pixel(image, x, y))
})

test('祛油光减弱局部白反光并恢复肤色，保留眼睛、亮度纹理和平坦肤色', () => {
  const image = tile()
  assert.deepEqual(run(image, { oilControl: 100 }).data, image.data)
  paint(image, 120, 38, [242, 232, 221], 16, 15)
  paint(image, 128, 46, [246, 236, 225])
  paint(image, 124, 130, [242, 232, 221], 8, 9)
  paint(image, 80, 99, [245, 243, 240], 15, 5)
  const half = run(image, { oilControl: 50 })
  const full = run(image, { oilControl: 100 })
  for (const [x, y] of [
    [126, 45],
    [128, 134],
  ]) {
    const original = pixel(image, x, y),
      changed = pixel(full, x, y)
    assert.ok(changed[1] < pixel(half, x, y)[1] && pixel(half, x, y)[1] < original[1])
    assert.ok(changed[0] - changed[2] > original[0] - original[2])
  }
  assert.ok(pixel(full, 128, 46)[1] - pixel(full, 129, 46)[1] >= 3)
  assert.deepEqual(pixel(full, 86, 101), pixel(image, 86, 101))
  assert.deepEqual(pixel(full, 128, 153), pixel(image, 128, 153))
  assert.deepEqual(pixel(full, 3, 3), pixel(image, 3, 3))
})

test('强侧光、硬阴影和均匀渐变不会被祛油光画成暗边', () => {
  for (const [ux, uy] of [
    [1, 0],
    [0, -1],
    [1, 1],
    [-1, 1],
  ]) {
    const image = tile()
    for (let y = 0; y < 256; y++)
      for (let x = 0; x < 256; x++) {
        const shadow = (x - 128) * ux + (y - 46) * uy < 0
        paint(image, x, y, shadow ? [138, 88, 61] : [236, 198, 151])
      }
    const fixed = run(image, { oilControl: 100 })
    for (let y = 40; y < 53; y++)
      for (let x = 112; x < 145; x++) assert.deepEqual(pixel(fixed, x, y), pixel(image, x, y))
  }
  const gradient = tile()
  for (let x = 0; x < 256; x++) {
    const step = Math.round(x / 2)
    paint(gradient, x, 0, [114 + step, 84 + step, 63 + step], 1, 256)
  }
  const fixed = run(gradient, { oilControl: 100 })
  for (let x = 90; x < 173; x++) assert.deepEqual(pixel(fixed, x, 44), pixel(gradient, x, 44))
})

test('不同肤色的白反光逐档减弱，色相随邻近肤色，保留周围肤色和亮度纹理', () => {
  for (const colour of [
    [224, 208, 182],
    [212, 176, 127],
    [198, 148, 121],
    [138, 88, 71],
    [95, 64, 53],
    [67, 45, 34],
  ]) {
    const image = tile()
    paint(image, 0, 0, colour, 256, 256)
    paint(image, 119, 39, [248, 248, 248], 16, 16)
    let last = 248
    for (const strength of [25, 50, 75, 100]) {
      const result = run(image, { oilControl: strength })
      const [r, g, b] = pixel(result, 127, 46)
      assert.ok(g < last && g >= colour[1])
      assert.ok(r >= g && g >= b)
      assert.deepEqual(pixel(result, 102, 46), pixel(image, 102, 46))
      if (strength === 100) {
        const originalHue = (colour[0] - colour[1]) / (colour[0] - colour[2])
        const correctedHue = (r - g) / (r - b)
        assert.ok(Math.abs(originalHue - correctedHue) < 0.08)
      }
      last = g
    }
  }
})

test('眉唇微调不改变高低频和油光的取样范围，皮肤步骤保留眼睛与唇缘', () => {
  const picture = tile()
  const points = mesh()
  // A curved brow can extend beyond a simple scaled copy of its polygon.
  for (const [id, x, y] of [
    [70, 58, 89],
    [63, 71, 76],
    [105, 82, 71],
    [66, 96, 72],
    [107, 110, 78],
    [55, 106, 84],
    [65, 95, 79],
    [52, 83, 79],
    [53, 73, 81],
    [46, 60, 91],
  ])
    points[id] = { x: x / 256, y: y / 256 }
  for (let y = 0; y < 256; y++)
    for (let x = 0; x < 256; x++) {
      const wave = Math.round(15 * Math.sin(x / 4) + 10 * Math.sin(y / 5)) + ((x + y) % 2 ? 3 : -3)
      paint(picture, x, y, [191 + wave, 145 + wave, 118 + wave])
    }
  paint(picture, 69, 73, [86, 52, 31], 32, 7)
  paint(picture, 81, 95, [48, 39, 29], 14, 14)
  paint(picture, 97, 165, [175, 101, 92], 60, 34)
  paint(picture, 74, 63, [235, 228, 216], 9, 8)
  const params = {
    frequency: 80,
    highFrequency: 20,
    oilControl: 87,
    eyeBags: 40,
    acne: 80,
    spots: 60,
    textureKeep: 52,
  }
  const base = run(picture, params, points)
  const nearZero = run(picture, { ...params, browColor: 1, lipColor: 1 }, points)
  assert.deepEqual(nearZero.data, base.data)
  const makeup = { browColor: 90, lipColor: 85, lipGloss: 65 }
  const solo = run(picture, makeup, points)
  const combination = run(picture, { ...params, ...makeup }, points)
  let changed = 0
  for (let i = 0; i < picture.data.length; i += 4) {
    const touched =
      solo.data[i] !== picture.data[i] ||
      solo.data[i + 1] !== picture.data[i + 1] ||
      solo.data[i + 2] !== picture.data[i + 2]
    const different =
      combination.data[i] !== base.data[i] ||
      combination.data[i + 1] !== base.data[i + 1] ||
      combination.data[i + 2] !== base.data[i + 2]
    if (different) changed++
    if (different && !touched) assert.fail('妆容影响了眉唇外的皮肤 ' + i)
  }
  assert.ok(changed > 200)
  for (const [x, y] of [
    [88, 102],
    [95, 102],
    [117, 191],
    [121, 165],
  ])
    assert.deepEqual(pixel(base, x, y), pixel(picture, x, y))
})

test('额纹、眉间、眼周、眼袋和两侧法令纹只校正对应方向的局部谷值', () => {
  const marks = [
    ['foreheadLines', 96, 48, 31, 2],
    ['browLines', 127, 60, 2, 21],
    ['eyeLines', 44, 107, 21, 2],
    ['eyeBags', 69, 123, 36, 5],
    ['smileLines', 82, 170, 2, 21],
    ['smileLinesRight', 172, 170, 2, 21],
  ] as const
  const image = tile()
  for (const [, x, y, w, h] of marks) paint(image, x, y, [175, 125, 98], w, h)
  paint(image, 145, 42, [58, 37, 26], 3, 3)
  for (const [key, x, y, w, h] of marks) {
    const output = run(image, { [key]: 100 })
    const u = x + Math.floor(w / 2),
      v = y + Math.floor(h / 2)
    const [r, g, b] = pixel(output, u, v)
    assert.ok(g > 129 && g < 148, key + ' ' + g)
    assert.equal(r - g, 50)
    assert.equal(g - b, 27)
    assert.deepEqual(pixel(output, 146, 43), pixel(image, 146, 43))
    for (const [other, x0, y0, w0, h0] of marks)
      if (other !== key) {
        const tx = x0 + Math.floor(w0 / 2),
          ty = y0 + Math.floor(h0 / 2)
        assert.deepEqual(pixel(output, tx, ty), pixel(image, tx, ty), key + ' ' + other)
      }
  }
  const edge = tile()
  paint(edge, 80, 49, [155, 105, 78], 90, 52)
  assert.deepEqual(pixel(run(edge, { foreheadLines: 100 }), 108, 50), pixel(edge, 108, 50))
})

test('眼白、虹膜和已有眼神光分开处理。无虹膜、闭眼、无反光时不会补造亮点', () => {
  const img = tile()
  paint(img, 66, 92, [151, 138, 128], 44, 21)
  paint(img, 80, 94, [67, 52, 41], 16, 16)
  paint(img, 86, 100, [9, 9, 9], 4, 4)
  paint(img, 85, 99, [166, 165, 159])
  const white = run(img, { sclera: 100 })
  const iris = run(img, { irisLight: 100 })
  const glint = run(img, { catchlight: 100 })
  assert.ok(pixel(white, 101, 102)[1] > 150)
  assert.ok(pixel(white, 101, 102)[0] - pixel(white, 101, 102)[2] < 11)
  assert.deepEqual(pixel(white, 93, 102), pixel(img, 93, 102))
  assert.ok(pixel(iris, 93, 102)[1] > 60)
  assert.deepEqual(pixel(iris, 101, 102), pixel(img, 101, 102))
  assert.ok(pixel(glint, 85, 99)[1] > 184)
  for (const out of [white, iris, glint]) assert.deepEqual(pixel(out, 88, 102), pixel(img, 88, 102))
  const params = { sclera: 100, irisLight: 100, catchlight: 100 }
  const closed = mesh()
  closed[145] = closed[159]
  closed[374] = closed[386]
  assert.deepEqual(run(img, params, closed).data, img.data)
  assert.deepEqual(run(img, params, mesh().slice(0, 468)).data, img.data)
  const flat = tile()
  assert.deepEqual(run(flat, { catchlight: 100 }).data, flat.data)
})

test('牙齿去黄和细节保护牙龈、暗隙、嘴唇，嘴部闭合不美化牙齿', () => {
  const img = tile()
  paint(img, 104, 174, [206, 193, 150], 48, 13)
  paint(img, 117, 180, [218, 205, 162])
  paint(img, 130, 180, [49, 38, 29])
  paint(img, 137, 180, [200, 93, 114])
  const yellow = run(img, { toothTone: 100 })
  const clarity = run(img, { toothDetail: 100 })
  assert.ok(pixel(yellow, 118, 180)[0] - pixel(yellow, 118, 180)[2] < 16)
  assert.ok(pixel(clarity, 117, 180)[1] > 205)
  const combined = pixel(run(img, { teeth: 100, toothTone: 100 }), 118, 180)
  assert.ok(combined[0] >= combined[2] && combined[0] - combined[2] < 10)
  for (const output of [yellow, clarity])
    for (const x of [130, 137]) assert.deepEqual(pixel(output, x, 180), pixel(img, x, 180))
  const closed = mesh()
  closed[13] = closed[14]
  assert.deepEqual(run(img, { toothTone: 100, toothDetail: 100 }, closed).data, img.data)
})

test('眉唇只调整眉毛和唇缘内侧，唇纹降低阴影且光泽仅增强已有反光', () => {
  const image = tile()
  paint(image, 68, 75, [109, 87, 75], 40, 8)
  paint(image, 97, 163, [182, 93, 88], 60, 36)
  paint(image, 120, 187, [160, 71, 66], 1, 8)
  paint(image, 133, 191, [205, 116, 111])
  const brows = run(image, { browColor: 100 })
  const lip = run(image, { lipColor: 100 })
  const fill = run(image, { lipLines: 100 })
  const gloss = run(image, { lipGloss: 100 })
  assert.ok(pixel(brows, 88, 79)[0] < 100)
  assert.ok(pixel(lip, 117, 191)[0] > 190)
  assert.ok(pixel(fill, 120, 191)[0] > 165)
  assert.ok(pixel(gloss, 133, 191)[1] > 116)
  for (const result of [brows, lip, fill, gloss]) {
    for (const [x, y] of [
      [129, 180],
      [95, 180],
      [88, 72],
      [88, 91],
      [112, 202],
    ])
      assert.deepEqual(pixel(result, x, y), pixel(image, x, y))
  }
})

test('新滑杆全局、单人、跨片匹配、保护同步及 ISLOOK 导入导出数据一致', () => {
  const landmarks = { faces: [mesh(-32), mesh(32)], bodies: [] }
  const group = changePortrait(undefined, landmarks, all)!
  const single = changePortrait(
    group,
    landmarks,
    { oilControl: 0, smileLines: 31, smileLinesRight: 12, lipColor: 41 },
    { face: 1 },
  )!
  const sync = changePortrait(
    single,
    landmarks,
    { oilControl: 49, smileLinesRight: 1 },
    undefined,
    'protect',
  )!
  assert.equal(valuesFor(sync, { face: 0 }).oilControl, 100)
  assert.equal(valuesFor(sync, { face: 1 }).oilControl, 0)
  assert.equal(valuesFor(sync, { face: 1 }).smileLinesRight, 12)
  const p = extractStyle({ ...blank(), portrait: single }, landmarks, 1, 1, false)
  assert.deepEqual(p.portrait, { oilControl: 0, smileLines: 31, smileLinesRight: 12, lipColor: 41 })
  assert.ok(
    fieldGroups(p)
      .flatMap((group) => group.entries)
      .some((entry) => entry.name === '法令纹 · 右'),
  )
  const cleared = changePortrait(single, landmarks, all, { face: 1 }, 'reset')
  assert.equal(valuesFor(cleared, { face: 1 }).lipColor, 100)
  const preset = { name: '眉唇精修', values: {}, portrait: all }
  assert.deepEqual(parsePresetFile('portrait.islook', serializePreset(preset)).preset, preset)
  for (const key of finishKeys) {
    assert.equal(scaledPreset(preset, 50).portrait![key], 50)
    assert.throws(() => serializePreset({ ...preset, portrait: { [key]: -1 } }))
    assert.throws(() => serializePreset({ ...preset, portrait: { [key]: 101 } }))
  }
  const input = tile()
  assert.deepEqual(
    retouchSkin(input, [{ points: mesh(), params: { ...portraitDefaults, ...all } }]).data,
    run(input, all).data,
  )
})

test('翻转和旋转后左右分调跟随原始人脸，不随画面方向重新排序', () => {
  const input = tile()
  paint(input, 82, 170, [175, 125, 98], 2, 21)
  paint(input, 172, 170, [175, 125, 98], 2, 21)
  paint(input, 123, 41, [242, 232, 221], 10, 12)
  paint(input, 66, 92, [151, 138, 128], 44, 21)
  paint(input, 80, 94, [67, 52, 41], 16, 16)
  const params = { smileLines: 100, smileLinesRight: 0, oilControl: 85, sclera: 75, irisLight: 85 }
  const original = run(input, params)
  for (const rotate of [true, false]) {
    const transformed = new ImageData(256, 256)
    const points = mesh().map(({ x, y }) => (rotate ? { x: 1 - y, y: x } : { x: 1 - x, y }))
    const xy = (x: number, y: number) => (rotate ? [255 - y, x] : [255 - x, y])
    for (let y = 0; y < 256; y++)
      for (let x = 0; x < 256; x++) {
        const [u, v] = xy(x, y)
        paint(transformed, u, v, pixel(input, x, y))
      }
    const result = run(transformed, params, points)
    for (const [x, y] of [
      [82, 180],
      [172, 180],
      [128, 45],
      [101, 102],
      [93, 102],
    ]) {
      const [u, v] = xy(x, y)
      assert.deepEqual(pixel(result, u, v), pixel(original, x, y))
    }
  }
})

test('大图的低分辨率场只回写局部亮度与色差，保留小痣和透明边缘', () => {
  const scale = 5
  const large = new ImageData(256 * scale, 256 * scale)
  paint(large, 0, 0, [126, 83, 57, 255], large.width, large.height)
  paint(large, 119 * scale, 39 * scale, [211, 184, 169], 16 * scale, 16 * scale)
  paint(large, 127 * scale, 45 * scale, [32, 31, 28])
  paint(large, 128 * scale, 45 * scale, [213, 184, 169, 201])
  const original = large.data.slice()
  const out = run(large, { oilControl: 88 })
  assert.ok(pixel(out, 130 * scale, 45 * scale)[1] < 163)
  for (const x of [127, 128])
    assert.deepEqual(pixel(out, x * scale, 45 * scale), pixel(large, x * scale, 45 * scale))
  assert.deepEqual(large.data, original)
})
