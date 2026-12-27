import { strict as assert } from 'node:assert'
import test from 'node:test'
import {
  applyFinish,
  defaultFinish,
  validFinish,
  scaledFinish,
  hasFinish,
  zones,
  primaries,
  ranges,
  postKeys,
  type FinishSettings,
} from '../../src/engine/finishing/index.ts'
import { autoLevels, levelHistogram, midpoint, moveLevel } from '../../src/engine/finishing/levels.ts'
import { defaults, gains, processImage } from '../../src/engine/imaging.ts'
import { levelValue } from '../../src/engine/finishing/tables.ts'
import { parsePresetFile, serializePreset } from '../../src/core/presetFiles.ts'
import { blank, modified, scaledPreset } from '../../src/core/model.ts'

class Frame {
  width: number
  height: number
  data: Uint8ClampedArray
  constructor(w: number, h: number) {
    this.width = w
    this.height = h
    this.data = new Uint8ClampedArray(4 * w * h)
  }
}
Object.assign(globalThis, { ImageData: Frame })
function strip(...colors: number[][]) {
  const image = new ImageData(colors.length, 1)
  colors.forEach((c, i) => image.data.set([c[0], c[1], c[2], c[3] ?? 255], 4 * i))
  return image
}
function rgb(image: ImageData, i = 0) {
  return [...image.data.slice(4 * i, 4 * i + 3)]
}
const greys = strip(...Array.from({ length: 256 }, (_, i) => [i, i, i]))
const tiles = strip(
  [239, 19, 48],
  [243, 175, 78],
  [115, 180, 65],
  [61, 217, 200],
  [20, 50, 212],
  [201, 77, 189],
  [223, 224, 224],
  [134, 132, 133],
  [8, 10, 13],
  [201, 34, 7, 0],
  [47, 158, 33, 103],
)
function mixed() {
  const v = defaultFinish()
  v.levels.rgb.gamma = 1.6
  v.levels.red.black = 30
  v.calibration.green.hue = 70
  v.selective.yellow.cyan = 51
  v.grade.shadows = { hue: 193, saturation: 42, luminance: -12 }
  v.grade.highlights = { hue: 48, saturation: 28, luminance: 4 }
  v.post.exposure = -0.3
  v.post.vibrance = 19
  return v
}

test('默认独立，中性、暂停、强度零、空参数和只换色相时精确旁路', () => {
  const a = defaultFinish(),
    b = defaultFinish()
  assert.equal(validFinish(a), true)
  assert.equal(hasFinish(), false)
  assert.equal(hasFinish(a), false)
  a.grade.midtones.hue = 293
  a.grade.balance = 30
  a.selective.relative = false
  assert.equal(hasFinish(a), false)
  assert.equal(applyFinish(tiles, a), tiles)
  assert.deepEqual(defaultFinish(), b)
  assert.notEqual(a.levels.red, a.levels.blue)
  assert.notEqual(a.selective.magenta, a.selective.white)
  assert.equal(hasFinish({ ...mixed(), enabled: false }), false)
  assert.equal(applyFinish(tiles, { ...mixed(), strength: 0 }), tiles)
  assert.equal(applyFinish(tiles, { ...mixed(), enabled: false }), tiles)
  assert.equal(modified({ ...blank(), finish: mixed() }), true)
  assert.equal(modified({ ...blank(), finish: b }), false)
})

test('输入黑白场范围、通道隔离、伽马中心、输出黑白场及反相', () => {
  const cfg = defaultFinish()
  cfg.levels.red = { black: 20, white: 220, gamma: 2, outputBlack: 10, outputWhite: 240 }
  const result = applyFinish(greys, cfg)
  assert.deepEqual(rgb(result, 10), [10, 10, 10])
  assert.deepEqual(rgb(result, 70), [125, 70, 70])
  assert.deepEqual(rgb(result, 234), [240, 234, 234])
  assert.equal(midpoint(cfg.levels.red), 70)
  assert.equal(moveLevel(cfg.levels.red, 'gamma', 70).gamma, 2)
  assert.equal(moveLevel(cfg.levels.red, 'gamma', -10).gamma, 9.99)
  assert.equal(moveLevel(cfg.levels.red, 'gamma', 400).gamma, 0.1)
  assert.equal(moveLevel(cfg.levels.red, 'white', 0).white, 21)
  assert.equal(moveLevel(cfg.levels.red, 'black', 255).black, 219)
  cfg.levels.rgb.outputWhite = 0
  cfg.levels.rgb.outputBlack = 255
  assert.deepEqual(rgb(applyFinish(greys, cfg), 70), [130, 185, 185])
  assert.equal(levelValue(33, cfg.levels.green), 33)
  for (let i = 1; i < 256; i++) assert.ok(result.data[4 * i] >= result.data[4 * i - 4])
})

test('极窄输入窗口保持端点，反相和等值输出不受伽马极值影响', () => {
  for (const black of [0, 127, 254]) {
    for (const gamma of [0.1, 9.99]) {
      const v = defaultFinish()
      v.levels.green = { black, white: black + 1, gamma, outputBlack: 255, outputWhite: 0 }
      v.levels.blue = { black, white: black + 1, gamma, outputBlack: 19, outputWhite: 19 }
      assert.ok(validFinish(v))
      const out = applyFinish(greys, v)
      for (let j = 0; j < 256; j++) assert.deepEqual(rgb(out, j), [j, j <= black ? 255 : 0, 19])
    }
  }
})

test('自动色阶忽略透明和孤立的异常像素，不拉伸单色图和窄范围', () => {
  const sample = strip(
    ...Array.from({ length: 600 }, (_, i) => (i < 300 ? [37, 141, 227] : [214, 140, 169])),
    [0, 1, 0],
    [255, 141, 255],
    [255, 1, 255, 0],
  )
  const base = defaultFinish().levels.rgb
  const bins = levelHistogram(sample, 'red')
  assert.equal(bins[255], 1)
  assert.equal(bins[0], 1)
  assert.deepEqual(autoLevels(bins, base), { ...base, black: 37, white: 214 })
  assert.equal(autoLevels(levelHistogram(sample, 'green'), base), undefined)
  assert.equal(autoLevels(new Uint32Array(256), base), undefined)
  assert.equal(autoLevels(bins, { ...base, outputWhite: 0 }), undefined)
  assert.equal(autoLevels(bins.subarray(0, 12), base), undefined)
  const once = { ...base, black: 37, white: 214 }
  const cfg = defaultFinish()
  cfg.levels.red = once
  assert.deepEqual(autoLevels(levelHistogram(applyFinish(sample, cfg), 'red'), once), once)
})

test('分级的四个色轮保留黑白端点，混合与平衡控制落色范围', () => {
  for (const k of zones) {
    const cfg = defaultFinish()
    cfg.grade[k] = { hue: 240, saturation: 63, luminance: 0 }
    const out = applyFinish(greys, cfg)
    assert.deepEqual(rgb(out), [0, 0, 0])
    assert.deepEqual(rgb(out, 255), [255, 255, 255])
    const p = k === 'shadows' ? 42 : k === 'highlights' ? 210 : 125
    const [r, g, b] = rgb(out, p)
    assert.ok(b > g && r === g, k)
    assert.ok(Math.abs(0.299 * r + 0.587 * g + 0.114 * b - p) < 0.51, k)
    if (k === 'shadows') assert.deepEqual(rgb(out, 220), [220, 220, 220])
    if (k === 'highlights') assert.deepEqual(rgb(out, 33), [33, 33, 33])
    cfg.grade[k].saturation = 0
    cfg.grade[k].luminance = 44
    assert.ok(
      rgb(applyFinish(greys, cfg), p).every((c) => c > p),
      k,
    )
  }
  const v = defaultFinish()
  v.grade.shadows.saturation = 60
  v.grade.blend = 0
  const before = applyFinish(greys, v)
  v.grade.blend = 100
  const overlap = applyFinish(greys, v)
  assert.notDeepEqual(rgb(before, 128), rgb(overlap, 128))
  v.grade.balance = 80
  assert.notDeepEqual(applyFinish(greys, v).data, overlap.data)
})

test('全局色轮配合 +5 EV 时，暗部在连续亮度上分级，不放大查表取整差值', () => {
  const cfg = defaultFinish()
  cfg.grade.global.luminance = 100
  cfg.post.exposure = 5
  const input = strip(...Array.from({ length: 512 }, (_, i) => [i % 8, (i >> 3) % 8, i >> 6]))
  const actual = applyFinish(input, cfg)
  const gain = gains(5)
  const expected = input.data.slice()
  for (let i = 0; i < expected.length; i += 4) {
    const y = (0.299 * expected[i] + 0.587 * expected[i + 1] + 0.114 * expected[i + 2]) / 255
    const delta = 70 * 4 * y * (1 - y)
    for (let c = i; c < i + 3; c++) {
      const x = expected[c] + delta
      const k = Math.floor(x)
      expected[c] = gain[k] + (gain[k + 1] - gain[k]) * (x - k)
    }
  }
  assert.deepEqual(actual.data, expected)
})

test('九组可选颜色独立覆盖色相和明暗，中性灰无交叉染色，绝对强度与相对模式区分', () => {
  const source = strip(
    [255, 0, 0],
    [255, 255, 0],
    [0, 255, 0],
    [0, 255, 255],
    [0, 0, 255],
    [255, 0, 255],
    [255, 255, 255],
    [128, 128, 128],
    [0, 0, 0],
  )
  for (const [index, k] of ranges.entries()) {
    const v = defaultFinish()
    v.selective.relative = false
    v.selective[k].black = k === 'black' ? -50 : 50
    const out = applyFinish(source, v)
    assert.notDeepEqual(rgb(out, index), rgb(source, index), k)
    for (let j = 0; j < 9; j++) if (index !== j && j !== 7) assert.deepEqual(rgb(out, j), rgb(source, j), k)
  }
  const test = strip([200, 50, 50], [120, 120, 120])
  const v = defaultFinish()
  v.selective.red.cyan = 50
  const relative = applyFinish(test, v)
  assert.deepEqual(rgb(relative), [141, 50, 50])
  assert.deepEqual(rgb(relative, 1), [120, 120, 120])
  v.selective.relative = false
  assert.deepEqual(rgb(applyFinish(test, v)), [125, 50, 50])
  const equal = defaultFinish()
  equal.selective.relative = false
  for (const k of ranges) equal.selective[k].yellow = 20
  const out = applyFinish(tiles, equal)
  for (let j = 0; j < tiles.width; j++) {
    if (tiles.data[j * 4 + 3] === 0) continue
    const [r, g, b] = rgb(tiles, j)
    assert.deepEqual(rgb(out, j), [r, g, Math.max(0, b - 51)])
  }
})

test('三个原色各自变化时灰轴恒定，阴影色调可在绿与洋红之间调整', () => {
  for (const k of primaries) {
    for (const key of ['hue', 'saturation'] as const) {
      const v = defaultFinish()
      v.calibration[k][key] = -60
      assert.deepEqual(applyFinish(greys, v).data, greys.data)
      assert.notDeepEqual(applyFinish(tiles, v).data, tiles.data)
    }
  }
  const v = defaultFinish()
  v.calibration.shadowTint = 70
  const out = applyFinish(greys, v)
  assert.ok(rgb(out, 72)[0] > rgb(out, 72)[1])
  assert.ok(rgb(out, 72)[0] - 72 > rgb(out, 195)[0] - 195)
})

test('后调色独立参数和基础调色使用一致的曝光、白平衡、色调曲线', () => {
  for (const k of postKeys) {
    const v = defaultFinish()
    v.post[k] = k === 'exposure' ? 0.36 : 51
    const result = applyFinish(tiles, v)
    const main = processImage(tiles, { ...defaults, ...v.post })
    assert.notDeepEqual(result.data, tiles.data, k)
    assert.deepEqual(result.data, main.data, k)
  }
})

test('输出不修改源图、参数和透明像素。整体强度按最终颜色混合，保持确定性', () => {
  const cfg = mixed()
  const before = structuredClone(cfg)
  const source = tiles.data.slice()
  const strong = applyFinish(tiles, cfg)
  const half = applyFinish(tiles, scaledFinish(cfg, 50))
  assert.deepEqual(strong.data, applyFinish(tiles, cfg).data)
  assert.deepEqual(source, tiles.data)
  assert.deepEqual(cfg, before)
  for (let i = 0; i < source.length; i++) {
    if (i % 4 === 3 || !source[i | 3]) assert.equal(strong.data[i], source[i])
    assert.ok(Math.abs(half.data[i] - (source[i] + strong.data[i]) * 0.5) <= 1)
  }
  assert.deepEqual(scaledFinish(cfg, 200), cfg)
  assert.equal(hasFinish(scaledFinish(cfg, -12)), false)
  assert.equal(hasFinish(scaledFinish(cfg, Number.NaN)), false)
  assert.ok(validFinish(scaledFinish({ ...cfg, strength: 33.33 }, 25)))
})

test('后调色单独保存 ISLOOK 并按比例套用。异常字段、非数值、越界和未知结构拒绝导入', () => {
  const v = mixed()
  const preset = { name: '胶片收尾', values: {}, finish: v }
  const saved = serializePreset(preset)
  assert.deepEqual(parsePresetFile('warm.islook', saved).preset, preset)
  assert.equal(scaledPreset(preset, 53).finish!.strength, 53)
  const mutations: Array<(s: FinishSettings) => void> = [
    (s) => {
      s.selective.white.cyan = Number.NaN
    },
    (s) => {
      s.selective.red.black = 101
    },
    (s) => {
      s.post.exposure = 5.1
    },
    (s) => {
      s.calibration.green.hue = 99.7
    },
    (s) => {
      s.levels.red.gamma = 0
    },
    (s) => {
      s.levels.blue.black = 255
    },
    (s) => {
      s.levels.rgb.white = s.levels.rgb.black
    },
    (s) => {
      s.grade.shadows.hue = -3
    },
    (s) => {
      s.grade.global.saturation = 101
    },
    (s) => {
      s.grade.blend = -1
    },
    (s) => {
      s.grade.balance = 120
    },
    (s) => {
      s.strength = 23.122
    },
    (s) => {
      Object.assign(s.grade, { file: 'other' })
    },
    (s) => {
      Object.assign(s.levels.red, { url: 'other' })
    },
    (s) => {
      Object.assign(s, { enabled: 1 })
    },
    (s) => {
      Object.assign(s.selective, { relative: 0 })
    },
    (s) => {
      Object.assign(s, { post: {} })
    },
    (s) => {
      Object.assign(s, { grade: null })
    },
  ]
  for (const mutate of mutations) {
    const next = structuredClone(v)
    mutate(next)
    assert.equal(validFinish(next), false)
    assert.equal(hasFinish(next), false)
    assert.equal(applyFinish(tiles, next), tiles)
    assert.throws(() => serializePreset({ ...preset, finish: next }))
  }
  assert.equal(validFinish(Object.create(v)), false)
  assert.equal(validFinish([]), false)
  assert.equal(validFinish(null), false)
})
