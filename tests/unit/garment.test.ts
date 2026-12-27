import test from 'node:test'
import assert from 'node:assert/strict'
import {
  applyGarment,
  garmentConfig,
  garmentMask,
  hasGarment,
  hasGarmentArea,
  manualGarment,
  paintGarment,
  scaledGarment,
  transformGarment,
  validGarment,
  type GarmentEdit,
  type GarmentSettings,
} from '../../src/engine/garment/index.ts'
import { garmentDivider } from '../../src/engine/garment/divider.ts'
import { createField, radii, tileSize } from '../../src/engine/garment/field.ts'
import { pack, unpack } from '../../src/engine/masks/raster.ts'
import type { Landmarks } from '../../src/engine/portrait/types.ts'
import { serializePreset, parsePresetFile } from '../../src/core/presetFiles.ts'
import {
  adjustFold,
  foldStrength,
  garmentQuick,
  withGarmentSettings,
} from '../../src/features/garment/controls.ts'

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
function frame(width: number, height: number, color: (x: number, y: number) => number[] | number) {
  const raw = new ImageData(width, height)
  for (let y = 0; y < height; y++)
    for (let x = 0, p = y * width * 4; x < width; x++, p += 4) {
      const c = color(x, y)
      if (typeof c === 'number') {
        raw.data[p] = raw.data[p + 1] = raw.data[p + 2] = c
        raw.data[p + 3] = 255
      } else {
        raw.data.set(c, p)
        raw.data[p + 3] = c[3] ?? 255
      }
    }
  return raw
}
function sample(image: ImageData, x: number, y: number) {
  const i = (image.width * y + x) * 4
  return Array.from(image.data.subarray(i, i + 4))
}
function cloth(w = 80, h = 48, label: (x: number, y: number) => number = () => 4) {
  const area = w * h
  const data = new Uint8Array(area * 2)
  data.fill(255, area)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) data[y * w + x] = 6 * label(x, y)
  return pack(w, h, 2, data)
}
const everything: GarmentSettings = {
  wrinkles: 68,
  texture: 42,
  white: 76,
  dark: 59,
  neutral: 57,
  dust: 95,
  lint: 95,
  sweat: 80,
  brightness: 14,
  saturation: 20,
}

test('衣物配方只装强度和色域，限制数值与字段并保留单独归零', () => {
  const map = cloth()
  const edit: GarmentEdit = {
    ...everything,
    map,
    custom: pack(map.w, map.h, 1, new Uint8Array(map.w * map.h)),
    manual: true,
    divider: { from: 'right', position: 34 },
    lowerFine: 0,
    range: 'light',
  }
  assert.deepEqual(garmentConfig(edit), { ...everything, lowerFine: 0, range: 'light' })
  assert.ok(validGarment(garmentConfig(edit)))
  assert.equal(garmentMask(edit), undefined)
  assert.equal(garmentMask({ ...edit, manual: undefined }), map)
  for (const bad of [
    edit,
    [],
    {},
    null,
    0,
    undefined,
    { wrinkles: -1 },
    { texture: 101 },
    { saturation: -101 },
    { upperFine: 0.5 },
    { lint: NaN },
    { white: '34' },
    { dyeHue: 360 },
    { dyeHue: -1 },
    { dye: 101 },
    { range: 'red' },
    { range: '__proto__' },
    { map },
    { manual: false },
    { divider: { from: 'top' } },
    { constructor: 34 },
  ])
    assert.ok(!validGarment(bad))
  assert.deepEqual(
    scaledGarment({ upperFine: 66, wrinkles: 13, saturation: -20, lowerFine: 0, range: 'dark' }, 50),
    { upperFine: 33, wrinkles: 7, saturation: -10, lowerFine: 0, range: 'dark' },
  )
  assert.equal(hasGarment(scaledGarment(edit, 0)), false)
  for (const [, style] of garmentQuick) {
    assert.ok(validGarment(style))
    const result = withGarmentSettings(edit, style)
    assert.deepEqual(garmentConfig(result), style)
    assert.equal(result.map, map)
    assert.equal(result.custom, edit.custom)
    assert.equal(result.divider, edit.divider)
  }
})

test('整体和上下装的粗细褶皱各自调节，一键统一后不留隐藏覆盖', () => {
  let edit: GarmentEdit = { map: cloth(), wrinkles: 50 }
  edit = adjustFold(edit, '上衣', 'fine', 0)
  assert.equal(foldStrength(edit, '上衣', 'both'), 25)
  assert.equal(foldStrength(edit, '下装', 'fine'), 50)
  edit = adjustFold(edit, '下装', 'coarse', 20)
  assert.equal(foldStrength(edit, '上衣', 'coarse'), 50)
  assert.equal(foldStrength(edit, '下装', 'coarse'), 20)
  edit = adjustFold(edit, '整体', 'fine', 60)
  assert.equal(foldStrength(edit, '下装', 'fine'), 60)
  assert.equal(foldStrength(edit, '上衣', 'fine'), 60)
  assert.equal(foldStrength(edit, '下装', 'coarse'), 20)
  edit = adjustFold(edit, '整体', 'both', 39)
  assert.deepEqual(garmentConfig(edit), { wrinkles: 39 })
})

test('背景、头发、面部与身体皮肤、配饰和非完全不透明像素逐字节保持', () => {
  const map = cloth(120, 48, (x) => Math.floor(x / 20))
  const image = frame(120, 48, (x, y) => [115 + (x % 12), 119, 106, y === 24 ? 173 : y === 25 ? 0 : 255])
  const initial = image.data.slice()
  const edited = applyGarment(image, { map, ...everything })
  const overlay = applyGarment(image, { map }, true)
  let changed = 0
  for (let y = 0; y < 48; y++)
    for (let x = 0; x < 120; x++) {
      if (x >= 80 && x < 100 && y !== 24 && y !== 25) {
        if (sample(edited, x, y)[0] !== sample(image, x, y)[0]) changed++
      } else {
        assert.deepEqual(sample(edited, x, y), sample(image, x, y))
        assert.deepEqual(sample(overlay, x, y), sample(image, x, y))
      }
    }
  assert.ok(changed > 700)
  assert.deepEqual(image.data, initial)
  assert.equal(applyGarment(image, { map }), image)
  const empty = { map: cloth(20, 16, () => 0), ...everything }
  assert.equal(applyGarment(image, empty), image)
  assert.ok(!hasGarmentArea(empty))
})

test('独立人脸轮廓锁定误分类的脸，手绘添加也不会覆盖已有皮肤分区', () => {
  const source = frame(120, 80, () => 110)
  const face = Array.from({ length: 478 }, () => ({ x: 0.5, y: 0.5 }))
  ;[10, 338, 297, 284, 389, 454, 361, 397, 379, 400, 152, 176, 150, 172, 132, 234, 162, 54, 67, 109].forEach(
    (id, i) => {
      face[id] = {
        x: 0.5 + 0.16 * Math.cos((Math.PI * i) / 10),
        y: 0.5 + 0.25 * Math.sin((Math.PI * i) / 10),
      }
    },
  )
  const points = { faces: [face], bodies: [] }
  const map = cloth(120, 80, (x) => (x < 30 ? 2 : 4))
  const edit = paintGarment({ map, brightness: 90 }, { mode: 'add', points: [{ x: 0.12, y: 0.5, r: 0.09 }] })
  const output = applyGarment(source, edit, false, points)
  for (const x of [15, 48, 60, 72]) assert.deepEqual(sample(output, x, 40), sample(source, x, 40))
  assert.ok(sample(output, 97, 41)[0] > 130)
  assert.equal(garmentMask(edit), map)
})

test('手涂模式不伪造语义分区，撤销、擦除及原蒙版互不修改', () => {
  const settings = { ...manualGarment(149, 83), brightness: 44 }
  const original = frame(149, 83, () => 105)
  assert.equal(applyGarment(original, settings), original)
  const points = [
    { x: 0.25, y: 0.4, r: 0.08 },
    { x: 0.75, y: 0.4, r: 0.08 },
  ]
  const painted = paintGarment(settings, { points, mode: 'add' })
  assert.ok(hasGarmentArea(painted))
  assert.equal(garmentMask(painted), undefined)
  const alpha = unpack(painted.custom!).slice()
  const erased = paintGarment(painted, { points: [{ x: 0.5, y: 0.4, r: 0.05 }], mode: 'remove' })
  const before = applyGarment(original, painted),
    after = applyGarment(original, erased)
  assert.ok(sample(before, 74, 33)[0] > 105)
  assert.equal(sample(after, 74, 33)[0], 105)
  assert.equal(sample(after, 47, 33)[0], sample(before, 47, 33)[0])
  assert.equal(sample(before, 17, 73)[0], 105)
  assert.deepEqual(unpack(painted.custom!), alpha)
  assert.ok(!settings.custom)
})

test('衣物亮色、暗色和彩色作用范围可独立选择，除杂色避免漂白鲜艳礼服', () => {
  const source = frame(90, 60, (x) => (x < 30 ? [205, 194, 180] : x < 60 ? [22, 27, 32] : [185, 20, 36]))
  const map = cloth()
  for (const [index, range] of (['light', 'dark', 'color'] as const).entries()) {
    const out = applyGarment(source, { map, range, brightness: 55 })
    for (const [i, x] of [15, 45, 75].entries()) {
      const original = sample(source, x, 35),
        current = sample(out, x, 35)
      if (index === i) assert.ok(current[0] > original[0])
      else assert.deepEqual(current, original)
    }
  }
  const neutral = applyGarment(source, { map, neutral: 90 })
  const [r, , b] = sample(neutral, 15, 35)
  assert.ok(r - b < 10)
  assert.deepEqual(sample(neutral, 75, 35), sample(source, 75, 35))
  const merged = applyGarment(source, { map, white: 70, dark: 60 })
  assert.ok(sample(merged, 15, 35)[0] > 205)
  assert.ok(sample(merged, 45, 35)[0] > 22)
  assert.deepEqual(sample(merged, 75, 35), sample(source, 75, 35))
  const gray = applyGarment(source, { map, saturation: -100 })
  const neutralPixel = sample(gray, 75, 35)
  assert.equal(neutralPixel[0], neutralPixel[1])
  assert.equal(neutralPixel[1], neutralPixel[2])
})

test('本地换色保留织纹、黑白端点、受保护区域，整包预设调强度不改目标色相', () => {
  const map = cloth(256, 120, (x) => (x < 192 ? 4 : 2))
  const original = frame(256, 120, (x, y) =>
    x < 20 ? 0 : x >= 170 && x < 192 ? 255 : 174 + 8 * ((x + y) % 2),
  )
  const settings = { dye: 100, dyeHue: 205 }
  const blue = applyGarment(original, { map, ...settings })
  const low = sample(blue, 58, 42)
  const high = sample(blue, 59, 42)
  assert.ok(low[2] - low[0] > 75)
  const luma = (p: number[]) => (77 * p[0] + 150 * p[1] + 29 * p[2]) / 256
  assert.ok(luma(high) - luma(low) >= 5.5)
  const red = applyGarment(original, { map, dyeHue: 0, dye: 100 })
  assert.ok(sample(red, 99, 37)[0] > sample(red, 99, 37)[2] + 75)
  const half = applyGarment(original, { map, ...scaledGarment(settings, 50) })
  const mid = sample(half, 58, 42)
  assert.ok(mid[2] > mid[0] && mid[2] - mid[0] < low[2] - low[0])
  for (const out of [blue, red, half])
    for (const x of [0, 18, 177, 190, 207, 238]) assert.deepEqual(sample(out, x, 43), sample(original, x, 43))
  assert.equal(applyGarment(original, { map, dyeHue: 205 }), original)
  assert.equal(applyGarment(original, { map, dyeHue: 205, dye: 0 }), original)
  const look = serializePreset({ name: '衣物蓝', values: {}, garment: scaledGarment(settings, 50) })
  assert.deepEqual(parsePresetFile('衣物蓝.islook', look).preset.garment, { dyeHue: 205, dye: 50 })
})

const stripe = (x: number, k: number) => Math.cos((x * 2 * Math.PI) / k)
const grain = (x: number, y: number) => ((x + y) % 2 ? 1 : -1)
function fabric(width: number, height: number, period: number) {
  return frame(width, height, (x, y) => 124 + Math.round(16 * stripe(x, period)) + 5 * grain(x, y))
}
function amplitudes(out: ImageData, period: number, top: number, bottom: number) {
  let fold = 0,
    weave = 0,
    n = 0
  for (let y = top; y < bottom; y++)
    for (let x = period * 2; x < out.width - period * 2; x++) {
      const v = out.data[(out.width * y + x) * 4] - 124
      fold += v * stripe(x, period)
      weave += v * grain(x, y)
      n++
    }
  return { fold: (2 * fold) / n, weave: weave / n }
}

test('去皱衰减中频褶皱，保留高频织纹和衣襟的高反差拼接线', () => {
  const original = fabric(768, 512, 16)
  const map = cloth()
  const out = applyGarment(original, { map, wrinkles: 100 })
  const before = amplitudes(original, 16, 48, 444),
    after = amplitudes(out, 16, 48, 444)
  assert.ok(after.fold > 0 && after.fold < before.fold * 0.4)
  assert.ok(after.weave > before.weave * 0.85)
  const detail = amplitudes(applyGarment(original, { map, texture: 65 }), 16, 48, 444)
  assert.ok(detail.weave > before.weave)
  const seam = frame(245, 69, (x) => (x < 110 ? 33 : 214))
  assert.deepEqual(applyGarment(seam, { map, wrinkles: 100 }).data, seam.data)
})

test('亮点和单根暗纤维分别由除尘与去细毛修复，保留非孤立图案', () => {
  const raw = frame(240, 96, (x, y) =>
    x === 55 && y === 35 ? 212 : x === 92 ? 57 : x > 140 && x < 180 ? 26 : 145,
  )
  const map = cloth(120, 48)
  const dust = applyGarment(raw, { map, dust: 100 }),
    lint = applyGarment(raw, { map, lint: 100 })
  assert.equal(sample(dust, 55, 35)[0], 145)
  assert.equal(sample(lint, 55, 35)[0], 212)
  assert.equal(sample(lint, 92, 35)[0], 145)
  assert.equal(sample(dust, 92, 35)[0], 57)
  for (let x = 135; x <= 185; x++) {
    assert.deepEqual(sample(dust, x, 52), sample(raw, x, 52))
    assert.deepEqual(sample(lint, x, 52), sample(raw, x, 52))
  }
})

test('汗渍淡化同时减弱局部暗斑和黄色偏色，均匀织物保持原值', () => {
  const image = frame(256, 156, (x, y) =>
    (x - 79) ** 2 + (y - 73) ** 2 < 36 ? [185, 179, 162] : [208, 208, 208],
  )
  const after = applyGarment(image, { map: cloth(), sweat: 100 })
  const [r, g, b] = sample(after, 79, 73)
  assert.ok(r > 185 && g > 179 && b > 162 && r - b < 23)
  assert.deepEqual(sample(after, 50, 50), [208, 208, 208, 255])
})

test('衣缘柔顺只在选区内侧压低碎褶，不带入外面的背景色', () => {
  const fabric = frame(256, 112, (x, y) => (x < 65 ? [230, 10, 45] : 145 + Math.round(14 * stripe(y, 9))))
  const map = cloth(256, 112, (x) => (x < 65 ? 0 : 4))
  const after = applyGarment(fabric, { map, edge: 100 })
  const inside = sample(after, 65, 36)
  assert.ok(inside[0] < sample(fabric, 65, 36)[0])
  assert.deepEqual(inside, [inside[0], inside[0], inside[0], 255])
  for (const col of [0, 64, 74, 105, 255])
    for (let y = 0; y < 112; y++) assert.deepEqual(sample(after, col, y), sample(fabric, col, y))
})

test('有可靠姿态才按肩胯分区，手动分界能覆盖自动，上装独立强度不影响下装', () => {
  const body = Array.from({ length: 33 }, () => ({ x: 0.5, y: 0.25, visibility: 0.96 }))
  body[23].y = body[24].y = 0.72
  const points: Landmarks = { faces: [], bodies: [body] }
  const valid = garmentDivider(640, 384, undefined, points)
  assert.equal(valid.automatic, true)
  assert.equal(valid.upper(100, 209), 1)
  assert.equal(valid.upper(100, 300), 0)
  const manual = garmentDivider(640, 384, { from: 'top', position: 36 }, points)
  assert.equal(manual.automatic, false)
  assert.equal(manual.upper(100, 209), 0)
  const raw = fabric(640, 384, 16)
  const out = applyGarment(raw, { map: cloth(), upperFine: 100, upperCoarse: 100 }, false, points)
  assert.ok(amplitudes(out, 16, 40, 175).fold < 6)
  assert.deepEqual(out.data.subarray(640 * 280 * 4), raw.data.subarray(640 * 280 * 4))
  body[23].visibility = 0.05
  assert.equal(garmentDivider(640, 384, undefined, points).automatic, false)
})

test('分块边缘可跨越取样。旋转和翻转后重算应与先渲染再旋转一致', () => {
  const w = 735,
    h = 456
  const source = frame(w, h, (x, y) => {
    const n = Math.round(84 + 33 * stripe(x + y, 32) + 8 * grain(x, y))
    return [n + 12, n, n - 4, x === 401 && y === 270 ? 100 : 255]
  })
  const edit: GarmentEdit = {
    map: cloth(105, 57, (x, y) => (x < 7 || x >= 100 || y < 4 || y > 54 ? 0 : 4)),
    ...everything,
    lowerFine: 15,
    divider: { from: 'top', position: 39 },
  }
  const reference = applyGarment(source, edit)
  for (const rotate of [true, false]) {
    const flip = (img: ImageData) =>
      frame(rotate ? h : w, rotate ? w : h, (x, y) =>
        sample(img, rotate ? y : w - 1 - x, rotate ? h - 1 - x : y),
      )
    const expected = flip(reference)
    const actual = applyGarment(flip(source), transformGarment(edit, rotate))
    let peak = 0,
      total = 0
    for (let p = 0; p < actual.data.length; p++) {
      const delta = Math.abs(expected.data[p] - actual.data[p])
      peak = Math.max(peak, delta)
      total += delta
    }
    assert.ok(peak <= 1 && total < expected.data.length * 0.0005, 'peak ' + peak + ' total ' + total)
  }
})

test('积分窗在最大半径、窄图和末尾小块不溢出，错配蒙版拒绝渲染', () => {
  const r = radii(16384).stain
  const input = frame(tileSize + 2 * r, tileSize + 2 * r, () => 255)
  const field = createField(input, () => 1, 'all', r, true)
  field.fill(r, r, r + tileSize, r + tileSize)
  const stats = field.measure(tileSize, r, r, true)
  assert.deepEqual(stats, { mean: 255, red: 255, blue: 255, support: 1, variance: 0 })
  const tiny = frame(1, 33, () => 125)
  assert.deepEqual(
    applyGarment(tiny, { ...everything, brightness: 0, dark: 0, white: 0, map: cloth() }).data,
    tiny.data,
  )
  assert.throws(
    () => applyGarment(input, { map: cloth(), custom: pack(1, 1, 1, new Uint8Array(1)), brightness: 9 }),
    /衣物选区尺寸/,
  )
})

// Reproducible CPU-only timing on a synthetic quarter-frame cloth patch.
// No portrait, external image, GPU device or model download is involved.
if (process.env.IMAGESTRIDE_GARMENT_BENCH === '1')
  test('衣物组合调整的处理时间与分块工作内存', (t) => {
    for (const [width, height, runs] of [
      [1536, 1024, 7],
      [3072, 2048, 5],
      [6000, 4000, 3],
    ]) {
      const image = new ImageData(width, height)
      const clothMask = cloth(512, 342, (x, y) => (x >= 128 && x < 384 && y >= 171 ? 4 : 0))
      const settings = { ...everything, edge: 42, upperCoarse: 14, map: clothMask }
      const cols = new Uint8Array(width)
      for (let x = 0; x < width; x++) cols[x] = 122 + 16 * stripe(x, width / 48)
      for (let y = 0; y < height; y++)
        for (let x = 0, i = y * width * 4; x < width; x++, i += 4) {
          const value = cols[x] + 4 * grain(x, y)
          image.data[i] = value + 28
          image.data[i + 1] = value + 26
          image.data[i + 2] = value + 20
          image.data[i + 3] = 255
        }
      const run = () => applyGarment(image, settings)
      assert.notEqual(run(), image)
      const times = []
      for (let i = 0; i < runs; i++) {
        globalThis.gc?.()
        const start = performance.now()
        run()
        times.push(performance.now() - start)
      }
      const uint = t.mock.method(globalThis, 'Uint32Array')
      const float = t.mock.method(globalThis, 'Float64Array')
      const selected = t.mock.method(globalThis, 'Uint8Array')
      const adjusted = run()
      const working = [...uint.mock.calls, ...float.mock.calls, ...selected.mock.calls].reduce(
        (n, m) => n + m.result!.byteLength,
        0,
      )
      t.mock.restoreAll()
      t.diagnostic(
        [
          width,
          height,
          runs,
          times.sort((a, b) => a - b)[runs >> 1].toFixed(1),
          (working / 1048576).toFixed(2),
          (adjusted.data.byteLength / 1048576).toFixed(2),
        ].join(' | '),
      )
    }
  })
