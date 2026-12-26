import assert from 'node:assert/strict'
import test from 'node:test'
import { mesh, paint, pixel } from '../fixtures/portrait.ts'
import { enhanceSkin } from '../../src/engine/portrait/skin.ts'
import { changePortrait, valuesFor } from '../../src/engine/portrait/settings.ts'
import { portraitDefaults, type Skin } from '../../src/engine/portrait/types.ts'
import { capturePreset } from '../../src/core/presets/capture.ts'
import { portraitPresetGroups } from '../../src/core/presets/sections.ts'
import { parsePresetFile, serializePreset } from '../../src/core/presetFiles.ts'
import { blank, scaledPreset } from '../../src/core/model.ts'
import { extractStyle } from '../../src/engine/matching/style.ts'

const full = { flashReflection: 100, browEyeDetail: 100 }
const run = (input: ImageData, params: Partial<Skin>, points = mesh()) =>
  enhanceSkin(input, [{ points, params }])
function eyes(scale = 1, iris = [57, 48, 39]) {
  const size = Math.round(256 * scale)
  const image = new ImageData(size, size)
  for (let y = 0, i = 0; y < size; y++)
    for (let x = 0; x < size; x++, i += 4) {
      const u = (x + 0.5) / scale,
        v = (y + 0.5) / scale
      const dx = u - (u < 128 ? 88 : 168),
        dy = v - 102
      let r = 196,
        g = 148,
        b = 121
      if (Math.abs(dx) < 24 && Math.abs(v - 79) < 7) {
        const d = (v - 79 + 1.4 * Math.cos(dx * 0.14)) / 1.6
        const t = 89 * Math.exp((-d * d) / 2)
        r = 158 - t
        g = 129 - t
        b = 112 - t
      }
      if ((dx / 22) ** 2 + (dy / 11) ** 2 < 1) {
        const d = Math.hypot(dx, dy)
        const c = Math.max(0, Math.min(1, (d - 6.6) / 2.8))
        const pupil = Math.max(0, Math.min(1, (d - 2.8) / 1.1))
        const lash = 82 * Math.exp(-((dy + 8 - 0.008 * dx * dx) ** 2) / 2.9)
        r = iris[0] + (168 - iris[0]) * c - lash
        g = iris[1] + (159 - iris[1]) * c - lash
        b = iris[2] + (153 - iris[2]) * c - lash
        r = 20 + pupil * (r - 20)
        g = 18 + pupil * (g - 18)
        b = 17 + pupil * (b - 17)
      }
      image.data.set([r, g, b, 255], i)
    }
  return image
}
const saturation = (p: number[]) => Math.max(...p.slice(0, 3)) - Math.min(...p.slice(0, 3))
const luma = (p: number[]) => 0.299 * p[0] + 0.587 * p[1] + 0.114 * p[2]

function reflected() {
  const image = eyes(2)
  const points = mesh()
  const all: number[][] = []
  for (const side of [0, 1]) {
    const cx = side ? 336 : 176,
      cy = 204
    const ids = side ? [263, 387, 386, 385, 362, 380, 374, 373] : [33, 160, 159, 158, 133, 153, 145, 144]
    ids.forEach((id, k) => {
      const angle = -Math.PI + (k * Math.PI) / 4
      points[id] = {
        x: (cx + Math.cos(angle) * (side ? -36 : 38.5)) / 512,
        y: (cy + Math.sin(angle) * (side ? 10 : 11)) / 512,
      }
    })
    const center = side ? 473 : 468
    points[center] = { x: cx / 512, y: cy / 512 }
    for (let n = 1; n < 5; n++) {
      const angle = ((n - 1) * Math.PI) / 2
      points[center + n] = {
        x: (cx + 17 * Math.cos(angle)) / 512,
        y: (cy + (side ? 14.5 : 15) * Math.sin(angle)) / 512,
      }
    }
    // A broad area of warm skin in the same crop must not veto a
    // cyan glint. Its colour alone is insufficient to seed a correction.
    for (let y = cy - 18; y <= cy + 18; y++)
      for (let x = cx - 18; x <= cx + 18; x++) if (Math.abs(y - cy) >= 11) paint(image, x, y, [186, 113, 91])
    const xx = cx - (side ? 6 : 1),
      yy = cy + 7
    for (let dy = -8; dy <= 8; dy++)
      for (let dx = -7; dx <= 7; dx++) {
        const d = Math.hypot(dx / 6, dy / 7.5)
        if (d > 1) continue
        const dist = Math.abs(d - 0.78) / 0.25
        const g = Math.max(118, 226 - 80 * dist)
        const r = Math.round(12 + 84 * dist)
        const rgb = d < 0.55 ? [253, 253, 253] : [r, g, g - 20]
        paint(image, xx + dx, yy + dy, rgb)
        if (rgb[1] - rgb[0] > 19) all.push([xx + dx, yy + dy])
      }
  }
  return { image, points, all }
}

test('离散闪光反色按强度衰减红、青绿色偏，保留亮度、白色高光和周围眼色', () => {
  const input = eyes()
  paint(input, 86, 100, [38, 190, 171], 2, 2)
  paint(input, 167, 100, [204, 42, 28], 2, 2)
  paint(input, 90, 100, [247, 246, 249])
  paint(input, 171, 103, [188, 186, 181])
  const before = input.data.slice()
  assert.equal(run(input, { flashReflection: 0, browEyeDetail: 0 }), input)
  const half = run(input, { flashReflection: 50 }),
    max = run(input, { flashReflection: 100 })
  let changed = 0
  for (let i = 0; i < before.length; i += 4) {
    if (max.data[i] === before[i] && max.data[i + 1] === before[i + 1] && max.data[i + 2] === before[i + 2])
      continue
    changed++
    const original = [...before.subarray(i, i + 4)],
      after = [...max.data.subarray(i, i + 4)]
    assert.ok(Math.abs(luma(after) - luma(original)) <= 0.51)
    assert.equal(saturation(after), 0)
    assert.ok(Math.abs(saturation([...half.data.subarray(i, i + 4)]) - saturation(original) * 0.5) <= 1)
  }
  assert.equal(changed, 8)
  assert.deepEqual(pixel(max, 90, 100), pixel(input, 90, 100))
  assert.deepEqual(pixel(max, 171, 103), pixel(input, 171, 103))
  assert.deepEqual(input.data, before)
})

test('白芯彩色光晕延伸到下眼睑，暖色皮肤和眉眼清晰不改变反色选区或结果', () => {
  const { image, points, all } = reflected()
  const flash = run(image, { flashReflection: 75 }, points)
  const sharp = run(image, { browEyeDetail: 39 }, points)
  const both = run(image, { flashReflection: 75, browEyeDetail: 39 }, points)
  const locations = new Set(all.map(([x, y]) => y * image.width + x))
  const hits = [0, 0]
  for (let i = 0; i < image.data.length; i += 4) {
    const inside = locations.has(i / 4)
    const changed =
      flash.data[i] !== image.data[i] ||
      flash.data[i + 1] !== image.data[i + 1] ||
      flash.data[i + 2] !== image.data[i + 2]
    assert.equal(inside, changed)
    for (let c = 0; c < 4; c++) {
      if (inside) assert.equal(sharp.data[i + c], image.data[i + c])
      assert.equal(both.data[i + c], (inside ? flash : sharp).data[i + c])
    }
    if (inside) {
      assert.ok(flash.data[i + 1] - flash.data[i] <= 54)
      hits[(i / 4) % 512 > 256 ? 1 : 0]++
    }
  }
  assert.ok(hits[0] > 70 && hits[1] > 70)
  assert.deepEqual(pixel(both, 175, 211), [253, 253, 253, 255])
  assert.deepEqual(pixel(both, 330, 211), [253, 253, 253, 255])
  assert.notDeepEqual(both.data, flash.data)
})

test('自然绿瞳、琥珀色、白点、宽片镜面反光、横向光带和眼外颜色不能触发反色', () => {
  for (const iris of [
    [48, 100, 97],
    [65, 101, 65],
    [146, 98, 54],
    [54, 73, 122],
    [45, 39, 33],
  ]) {
    const image = eyes(1, iris)
    paint(image, 86, 101, [170, 102, 60], 2, 2)
    paint(image, 166, 100, [238, 239, 235], 3, 3)
    assert.deepEqual(run(image, { flashReflection: 100 }).data, image.data)
  }
  for (const [x, y, w, h] of [
    [78, 98, 20, 8],
    [82, 101, 13, 1],
    [88, 111, 3, 2],
    [88, 76, 3, 3],
    [95, 101, 3, 3],
  ]) {
    const image = eyes()
    paint(image, x, y, [47, 190, 162], w, h)
    assert.deepEqual(run(image, { flashReflection: 100 }).data, image.data)
  }
  const noisy = eyes(2)
  paint(noisy, 176, 204, [12, 237, 194])
  assert.deepEqual(run(noisy, { flashReflection: 100 }).data, noisy.data)
})

test('眉眼清晰只增强已有眉毛、眼睑和虹膜过渡，保留局部极值，不移动五官或改变色相', () => {
  const image = eyes()
  const out = run(image, { browEyeDetail: 100 })
  const light = run(image, { browEyeDetail: 38 })
  const changed = [0, 0, 0]
  for (let y = 0, i = 0; y < 256; y++)
    for (let x = 0; x < 256; x++, i += 4) {
      const dr = out.data[i] - image.data[i]
      assert.equal(out.data[i + 1] - image.data[i + 1], dr)
      assert.equal(out.data[i + 2] - image.data[i + 2], dr)
      assert.equal(out.data[i + 3], image.data[i + 3])
      if (!dr) continue
      assert.ok(y >= 71 && y < 115 && (Math.abs(x - 88) < 29 || Math.abs(x - 168) < 29))
      assert.ok(Math.abs(dr) <= 12 && Math.abs(light.data[i] - image.data[i]) <= 5)
      let min = 255,
        max = 0
      for (let v = y - 3; v <= y + 3; v++)
        for (let u = x - 3; u <= x + 3; u++) {
          const q = (v * 256 + u) * 4
          min = Math.min(min, image.data[q + 1])
          max = Math.max(max, image.data[q + 1])
        }
      assert.ok(out.data[i + 1] >= min && out.data[i + 1] <= max)
      changed[y < 90 ? 0 : y < 97 ? 1 : 2]++
    }
  assert.ok(changed[0] > 150 && changed[1] > 30 && changed[2] > 80)
  assert.deepEqual(pixel(out, 88, 102), pixel(image, 88, 102))
  const noisy = eyes()
  let seed = 49
  for (let x = 57; x < 112; x++)
    for (let y = 70; y < 90; y++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      const n = 118 + 12 * (seed / 2147483648 - 1)
      paint(noisy, x, y, [n, n, n])
    }
  const filtered = run(noisy, { browEyeDetail: 100 })
  for (let x = 57; x < 112; x++)
    for (let y = 70; y < 90; y++) assert.deepEqual(pixel(filtered, x, y), pixel(noisy, x, y))
})

test('缺失虹膜、侧脸、眼睛闭合、低证据与被遮挡的眼部均保守跳过', () => {
  const input = eyes()
  paint(input, 86, 100, [36, 175, 154], 2, 2)
  const closed = mesh()
  closed[145] = closed[159]
  closed[374] = closed[386]
  const side = mesh()
  side[5] = { ...side[5], x: 0.68 }
  const missing = mesh().slice(0, 468)
  const invalid = mesh()
  invalid[468].visibility = 0.2
  invalid[473].visibility = 0.2
  for (const points of [closed, side, missing, invalid])
    assert.deepEqual(run(input, full, points).data, input.data)
  const flat = new ImageData(256, 256)
  flat.data.fill(255)
  paint(flat, 86, 100, [38, 190, 171], 2, 2)
  assert.deepEqual(run(flat, full).data, flat.data)
  const alone = mesh(),
    neighbour = mesh(30)
  const held = enhanceSkin(input, [
    { points: alone, params: full },
    { points: neighbour, params: {} },
  ])
  assert.deepEqual(pixel(held, 86, 100), pixel(input, 86, 100))
  for (const alpha of [0, 115, 250]) {
    paint(input, 86, 100, [15, 230, 213, alpha], 2, 2)
    assert.deepEqual(pixel(run(input, full), 86, 100), pixel(input, 86, 100))
  }
})

test('翻转、旋转与不同渲染尺寸中，闪光定位随虹膜移动', () => {
  for (const s of [0.5, 1, 2, 4]) {
    const picture = eyes(s)
    paint(picture, 86 * s, 100 * s, [37, 194, 174], Math.ceil(s), Math.ceil(s))
    const out = run(picture, { flashReflection: 100 })
    assert.ok(saturation(pixel(out, 86 * s, 100 * s)) <= 1)
  }
  const { image, points } = reflected()
  const expected = run(image, full, points)
  for (const rotate of [false, true]) {
    const size = image.width,
      transformed = new ImageData(size, size)
    const index = (x: number, y: number) => 4 * (rotate ? x * size + size - 1 - y : y * size + size - 1 - x)
    for (let y = 0, i = 0; y < size; y++)
      for (let x = 0; x < size; x++, i += 4) transformed.data.set(image.data.subarray(i, i + 4), index(x, y))
    const coords = points.map(({ x, y }) => (rotate ? { x: 1 - y, y: x } : { x: 1 - x, y }))
    const actual = run(transformed, full, coords)
    let peak = 0
    for (let y = 0, i = 0; y < size; y++)
      for (let x = 0; x < size; x++, i += 4) {
        const p = index(x, y)
        for (let c = 0; c < 4; c++) peak = Math.max(peak, Math.abs(actual.data[p + c] - expected.data[i + c]))
      }
    assert.ok(peak <= 1, '方位变换后色差 ' + peak)
  }
})

test('单人显式归零、跟随共用值、跨图匹配和全套预设均保留眼部设置', () => {
  const frame = eyes()
  paint(frame, 86, 100, [35, 186, 161], 2, 2)
  const image = new ImageData(512, 256)
  for (let y = 0; y < 256; y++)
    for (const x of [0, 256]) image.data.set(frame.data.subarray(y * 1024, (y + 1) * 1024), (y * 512 + x) * 4)
  const landmarks = {
    faces: [0, 1].map((n) => mesh().map(({ x, y }) => ({ x: (x + n) / 2, y }))),
    bodies: [],
  }
  const off = { flashReflection: 0, browEyeDetail: 0 }
  const base = changePortrait(undefined, landmarks, full)
  const own = changePortrait(base, landmarks, off, { face: 1 })
  const reset = changePortrait(own, landmarks, off, { face: 1 }, 'reset')
  const render = (edit: typeof base) =>
    enhanceSkin(
      image,
      landmarks.faces.map((points, face) => ({ points, params: valuesFor(edit, { face }) })),
    )
  const single = render(own),
    both = render(base)
  assert.deepEqual(both.data, render(reset).data)
  for (let y = 0; y < 256; y++) {
    const i = y * 2048
    assert.deepEqual(single.data.subarray(i, i + 1024), both.data.subarray(i, i + 1024))
    assert.deepEqual(single.data.subarray(i + 1024, i + 2048), image.data.subarray(i + 1024, i + 2048))
  }
  assert.notDeepEqual(single.data, both.data)
  const edit = { ...blank(), portrait: own }
  const captured = capturePreset(edit, '闪光', { person: 1, aspect: 2 })
  assert.deepEqual(captured.portrait, off)
  assert.deepEqual(extractStyle(edit, landmarks, 1, 2, false).portrait, off)
  const preset = {
    name: '眼神与形体',
    values: { exposure: 0.15 },
    portrait: { flashReflection: 76, browEyeDetail: 36, waist: 8 },
  }
  assert.deepEqual(parsePresetFile('eyes.islook', serializePreset(preset)).preset, preset)
  const scaled = scaledPreset(preset, 50).portrait
  assert.equal(scaled?.flashReflection, 38)
  assert.equal(scaled?.browEyeDetail, 18)
  for (const key of ['flashReflection', 'browEyeDetail'] as const) {
    assert.equal(portraitDefaults[key], 0)
    assert.equal(portraitPresetGroups.find((g) => g.keys.includes(key))?.title, '眼睛')
    for (const value of [-1, 101])
      assert.throws(() => serializePreset({ ...preset, portrait: { [key]: value } }))
  }
})
