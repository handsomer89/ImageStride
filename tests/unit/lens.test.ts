import assert from 'node:assert/strict'
import test from 'node:test'
import {
  apertures,
  autoPlane,
  lensConfig,
  lensDefaults,
  lensFrom,
  paintFocus,
  pickFocus,
  transformLens,
  validLens,
  type LensSettings,
} from '../../src/engine/depth/lens.ts'
import { blurLens, showFocus } from '../../src/engine/depth/bokeh.ts'
import { pack, unpack } from '../../src/engine/masks/raster.ts'

class Frame {
  data: Uint8ClampedArray
  width: number
  height: number
  constructor(w: number, h: number) {
    this.width = w
    this.height = h
    this.data = new Uint8ClampedArray(4 * w * h)
  }
}
Object.assign(globalThis, { ImageData: Frame })

const map = (w: number, h: number, f: (x: number, y: number) => number) =>
  pack(
    w,
    h,
    1,
    Uint8Array.from({ length: w * h }, (_, i) => f(i % w, Math.floor(i / w))),
  )
const photo = (w: number, h: number, f: (x: number, y: number) => number | number[]) => {
  const p = new ImageData(w, h)
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const c = f(x, y)
      p.data.set(typeof c === 'number' ? [c, c, c, 255] : c, 4 * (y * w + x))
    }
  return p
}
const pixel = (p: ImageData, x: number, y: number) =>
  Array.from(p.data.subarray(4 * (y * p.width + x), 4 * (y * p.width + x + 1)))
const red = (p: ImageData, x: number, y: number) => p.data[4 * (y * p.width + x)]
const setup = (settings: Partial<LensSettings> = {}, depth = map(8, 4, () => 0)) =>
  lensFrom({ ...lensDefaults, auto: false, focus: 100, ...settings }, depth)

test('景深预设严格校验，只同步参数，排除当前照片的深度、选区、笔刷和取样点', () => {
  const edit = paintFocus(
    pickFocus(
      lensFrom(
        lensDefaults,
        map(8, 6, () => 100),
        map(4, 3, () => 255),
      ),
      0.6,
      0.7,
    ),
    { mode: 'add', points: [{ x: 0.5, y: 0.5, r: 0.2 }] },
  )
  assert.equal(validLens(edit), false)
  const settings = lensConfig(edit)
  assert.equal(validLens(settings), true)
  assert.deepEqual(Object.keys(settings).sort(), Object.keys(lensDefaults).sort())
  assert.equal(settings.focus, 39)
  assert.equal(settings.protect, false)
  for (const aperture of apertures) assert.equal(validLens({ ...settings, aperture }), true)
  for (const invalid of [
    { strength: -1 },
    { foreground: 101 },
    { background: NaN },
    { focus: 0.3 },
    { range: Infinity },
    { enabled: 0 },
    { auto: 1 },
    { protect: 'yes' },
    { aperture: 'moon' },
    { point: { x: 0.3, y: 0.6 } },
    { depth: edit.depth },
    { paint: edit.paint },
  ])
    assert.equal(validLens({ ...settings, ...invalid }), false)
  assert.equal(validLens(null), false)
  assert.equal(validLens([]), false)
  assert.equal(validLens({}), false)
  const bad = pack(2, 1, 2, new Uint8Array(4))
  assert.throws(() => lensFrom(lensDefaults, bad), /单通道/)
  assert.throws(() => lensFrom(lensDefaults, edit.depth, bad), /单通道/)
})

test('自动对焦随人物位置移动，空蒙版退回画面中心，点选取邻域中位并关闭人物保护', () => {
  const depth = map(60, 20, (x) => (x < 12 ? 220 : 38))
  const left = map(30, 10, (x) => (x < 5 ? 255 : 0))
  const empty = map(2, 1, () => 0)
  assert.equal(autoPlane(depth, left), 86)
  assert.equal(autoPlane(depth), 15)
  assert.equal(autoPlane(depth, empty), 15)
  const lens = lensFrom(lensDefaults, depth, left)
  assert.equal(lens.plane, 86)
  const right = pickFocus(lens, 0.75, 0.6)
  assert.equal(right.auto, false)
  assert.equal(right.protect, false)
  assert.equal(right.focus, 15)
  assert.equal(right.plane, 15)
  assert.deepEqual(right.point, { x: 0.75, y: 0.6 })
  assert.equal(pickFocus(right, Infinity, 1), right)
  assert.deepEqual(pickFocus(right, 1.3, -0.4).point, { x: 1, y: 0 })
  const outlier = setup(
    {},
    map(5, 5, (x, y) => (x === 2 && y === 2 ? 255 : 51)),
  )
  assert.equal(pickFocus(outlier, 0.5, 0.5).plane, 20)
  assert.equal(pickFocus(outlier, 1, 1).focus, 20)
  assert.equal(lensFrom({ ...right, auto: true }, depth, left, right).point, undefined)
})

test('重算深度时原位置重新取样，修正笔刷按新尺寸对齐，手动焦点不随模型改动', () => {
  const old = paintFocus(
    pickFocus(
      setup(
        {},
        map(20, 15, () => 51),
      ),
      0.25,
      0.75,
    ),
    { mode: 'remove', points: [{ x: 0.5, y: 0.5, r: 0.25 }] },
  )
  assert.equal(old.focus, 20)
  const depth = map(40, 30, (x) => (x < 20 ? 204 : 102))
  const refreshed = lensFrom({ ...old, protect: true }, depth, undefined, old)
  assert.equal(refreshed.plane, 80)
  assert.equal(refreshed.protect, true)
  assert.deepEqual(refreshed.point, old.point)
  assert.ok(refreshed.paint)
  assert.equal(refreshed.paint.w, 40)
  assert.equal(refreshed.paint.h, 30)
  assert.equal(unpack(refreshed.paint)[15 * 40 + 20], 0)
  assert.equal(unpack(refreshed.paint)[0], 128)
  assert.equal(unpack(old.paint!).length, 300)
  const manual = lensFrom({ ...old, focus: 42 }, depth, undefined, old)
  assert.equal(manual.plane, 42)
  assert.equal(manual.point, undefined)
})

test('旋转、镜像同步对焦坐标与三张栅格，来回变换不累积偏移', () => {
  const lens = paintFocus(
    pickFocus(
      lensFrom(
        lensDefaults,
        map(17, 9, (x, y) => x * 7 + y),
        map(8, 6, (x) => x * 15),
      ),
      0.23,
      0.72,
    ),
    { mode: 'add', points: [{ x: 0.15, y: 0.25, r: 0.1 }] },
  )
  const rotated = transformLens(lens, true)
  assert.deepEqual(rotated.point, { x: 0.28, y: 0.23 })
  assert.deepEqual([rotated.depth.w, rotated.depth.h], [9, 17])
  assert.equal(unpack(rotated.depth)[8], 0)
  assert.deepEqual(transformLens(lens, false).point, { x: 0.77, y: 0.72 })
  for (const rotate of [true, false]) {
    let result = lens
    for (let i = 0; i < (rotate ? 4 : 2); i++) result = transformLens(result, rotate)
    assert.deepEqual(result, lens)
  }
})

test('暂停、零强度、全部焦内与透明片保留原对象，零范围容许深度百分比取整', () => {
  const p = photo(100, 70, (x, y) => (x + 17 * y) % 256)
  const lens = setup()
  const snapshot = p.data.slice()
  assert.equal(blurLens(p, { ...lens, enabled: false }), p)
  assert.equal(blurLens(p, { ...lens, strength: 0 }), p)
  assert.equal(blurLens(p, { ...lens, plane: 0 }), p)
  assert.equal(blurLens(p, setup({ focus: 50, range: 100 })), p)
  const exact = pickFocus(
    setup(
      { range: 0 },
      map(5, 3, () => 126),
    ),
    0.4,
    0.4,
  )
  assert.equal(blurLens(p, exact), p)
  const transparent = photo(31, 29, () => [74, 95, 137, 0])
  assert.equal(blurLens(transparent, lens), transparent)
  assert.notEqual(blurLens(p, lens), p)
  assert.deepEqual(p.data, snapshot)
})

test('前景与背景分开虚化，焦内像素逐字节不变', () => {
  const p = photo(150, 50, (x, y) => ((x + y) % 2 ? 30 : 170))
  const depth = map(150, 50, (x) => (x < 50 ? 0 : x < 100 ? 128 : 255))
  const lens = setup({ focus: 50 }, depth)
  const all = blurLens(p, lens)
  const near = blurLens(p, { ...lens, background: 0 })
  const far = blurLens(p, { ...lens, foreground: 0 })
  assert.notEqual(red(all, 12, 12), red(p, 12, 12))
  assert.notEqual(red(all, 120, 12), red(p, 120, 12))
  assert.equal(red(near, 12, 12), red(p, 12, 12))
  assert.equal(red(far, 120, 12), red(p, 120, 12))
  assert.equal(red(far, 12, 12), red(all, 12, 12))
  assert.equal(red(near, 120, 12), red(all, 120, 12))
  for (let y = 0; y < p.height; y++) {
    const start = 4 * (y * p.width + 50)
    assert.deepEqual(all.data.subarray(start, start + 200), p.data.subarray(start, start + 200))
  }
  assert.equal(blurLens(p, { ...lens, foreground: 0, background: 0 }), p)
})

test('保护人物不向相邻缩略格串色，前后景共享格也不会互染', () => {
  const p = photo(1200, 20, (x) => (x < 601 ? [255, 0, 0, 255] : [0, 0, 150, 255]))
  const matte = map(1200, 20, (x) => (x < 601 ? 255 : 0))
  const lens = lensFrom(
    { ...lensDefaults, auto: false, focus: 100 },
    map(20, 1, () => 0),
    matte,
  )
  const protectedFrame = blurLens(p, lens)
  assert.deepEqual(pixel(protectedFrame, 601, 10), [0, 0, 150, 255])
  assert.deepEqual(protectedFrame.data, p.data)
  const noMatte = blurLens(p, { ...lens, protect: false })
  assert.ok(red(noMatte, 601, 10) > 100)
  const separated = blurLens(p, setup({ focus: 50 }, matte))
  assert.deepEqual(separated.data, p.data)
})

test('清晰笔刷与虚化笔刷分别覆盖离焦和保护，清空恢复原有景深，旧笔刷缓存只读', () => {
  const p = photo(130, 80, (x, y) => ((x + y) % 2 ? 190 : 25))
  const depth = map(130, 80, () => 0)
  const lens = setup({}, depth)
  const points = [
    { x: 0.3, y: 0.5, r: 0.1 },
    { x: 0.7, y: 0.5, r: 0.1 },
  ]
  const clear = paintFocus(lens, { mode: 'remove', points })
  assert.ok(clear.paint)
  const saved = unpack(clear.paint).slice()
  assert.equal(saved[40 * 130 + 65], 0)
  assert.equal(saved[0], 128)
  const sharp = blurLens(p, clear)
  assert.equal(red(sharp, 65, 40), red(p, 65, 40))
  assert.notEqual(red(sharp, 10, 10), red(p, 10, 10))
  const masked = { ...clear, matte: map(31, 11, () => 255) }
  assert.equal(blurLens(p, masked), p)
  const painted = paintFocus(masked, { mode: 'add', points })
  assert.deepEqual(unpack(clear.paint), saved)
  const out = blurLens(p, painted)
  assert.notEqual(red(out, 65, 40), red(p, 65, 40))
  assert.equal(red(out, 10, 10), red(p, 10, 10))
  assert.equal(blurLens(p, { ...painted, paint: undefined }), p)
  assert.equal(paintFocus(painted, { mode: 'add', points: [] }), painted)
})

test('景深可视化用远紫近黄并提亮焦带，焦内叠层纳入手绘修正，透明像素保留', () => {
  const p = photo(90, 27, (x, y) => (x === 0 ? [1, 2, 3, 0] : [20, 20, 20, y + 100]))
  const lens = setup(
    { focus: 50 },
    map(90, 27, (x) => (x < 30 ? 0 : x < 60 ? 128 : 255)),
  )
  const overlay = showFocus(p, lens, true)
  assert.deepEqual(pixel(overlay, 0, 0), [1, 2, 3, 0])
  assert.deepEqual(pixel(overlay, 13, 9), [85, 48, 142, 109])
  assert.deepEqual(pixel(overlay, 73, 9), [255, 241, 161, 109])
  assert.ok(red(overlay, 45, 9) > red(showFocus(p, { ...lens, plane: 0 }, true), 45, 9))
  const focus = showFocus(p, lens)
  assert.ok(red(focus, 45, 9) > 150)
  assert.equal(red(focus, 13, 9), 20)
  const mark = paintFocus(lens, { mode: 'remove', points: [{ x: 0.15, y: 0.35, r: 0.1 }] })
  assert.ok(red(showFocus(p, mark), 13, 9) > 150)
  assert.deepEqual(showFocus(p, mark, true).data, overlay.data)
})

test('五种光斑在点光源上形成不同投影，圆形 II 边缘亮，猫眼横向窄，光斑亮度只在高光起效', () => {
  const p = photo(301, 181, (x, y) => (x === 150 && y === 90 ? 255 : 20))
  const lens = setup({ strength: 100, highlights: 80 })
  const results = apertures.map((aperture) => blurLens(p, { ...lens, aperture }))
  const count = results.map((p) => {
    let n = 0
    for (let i = 0; i < p.data.length; i += 4) if (p.data[i] > 20) n++
    return n
  })
  assert.equal(count[0], count[1])
  assert.ok(count[0] > count[3] && count[3] > count[2] && count[2] > count[4])
  assert.equal(red(results[0], 150, 90), red(results[0], 159, 90))
  assert.ok(red(results[1], 150, 90) < red(results[1], 159, 90))
  assert.ok(red(results[4], 150, 99) > red(results[4], 159, 90))
  assert.ok(
    red(blurLens(p, { ...lens, highlights: 100 }), 150, 90) >
      red(blurLens(p, { ...lens, highlights: 0 }), 150, 90),
  )
  const dim = photo(60, 41, (x, y) => (x + y) % 160)
  assert.deepEqual(blurLens(dim, lens).data, blurLens(dim, { ...lens, highlights: 0 }).data)
})

test('小尺寸预览逐级变化，不把连续强度锁在同一整数半径', () => {
  const input = photo(300, 200, (x, y) => (x === 150 && y === 100 ? 255 : 20))
  const lens = setup()
  let prior = input
  for (let strength = 1; strength <= 100; strength++) {
    const out = blurLens(input, { ...lens, strength })
    assert.equal(
      Buffer.from(out.data.buffer).equals(Buffer.from(prior.data.buffer)),
      false,
      '强度 ' + strength,
    )
    prior = out
  }
})

test('曝光恒定、窄幅和半透明边缘保持底色及透明度，隐藏的透明色不漏出', () => {
  for (const aperture of apertures) {
    const lens = setup({ strength: 93, aperture })
    for (const [w, h] of [
      [1, 1],
      [1, 140],
      [141, 1],
      [161, 91],
    ]) {
      const p = photo(w, h, (x, y) => ((x + y) % 5 ? [140, 35, 97, 20 + ((x * y) % 235)] : [255, 1, 244, 0]))
      assert.deepEqual(blurLens(p, lens).data, p.data)
    }
  }
})

test('由全尺寸渲染缩小后的焦内外过渡与预览一致', () => {
  const scene = (w: number, h: number) =>
    photo(w, h, (x, y) => {
      const u = (x + 0.5) / w,
        v = (y + 0.5) / h
      return Math.round(120 + 40 * Math.sin(48 * u) * Math.cos(16 * v) + 65 * Math.sin(v * 170))
    })
  const depth = map(60, 40, (x) => (x * 255) / 59)
  const lens = setup({ focus: 53, strength: 69 }, depth)
  const small = blurLens(scene(192, 128), lens)
  const large = blurLens(scene(1536, 1024), lens)
  let sum = 0,
    peak = 0
  for (let x = 2; x < small.width - 2; x++)
    for (let y = 2; y < small.height - 2; y++) {
      let sr = 0
      for (let i = 0; i < 8; i++) for (let j = 0; j < 8; j++) sr += red(large, x * 8 + i, y * 8 + j)
      const d = Math.abs(sr / 64 - red(small, x, y))
      peak = Math.max(d, peak)
      sum += d
    }
  assert.ok(sum / ((small.width - 4) * (small.height - 4)) < 2)
  assert.ok(peak < 12)
})

if (process.env.IMAGESTRIDE_LENS_PERF === '1') {
  test('镜头虚化合成耗时，不包含深度推理或文件解码', () => {
    for (const [w, h] of [
      [640, 400],
      [1080, 720],
      [1800, 1200],
      [6000, 4000],
    ]) {
      const depth = map(518, 345, (x) => (x * 255) / 517)
      const matte = map(518, 345, (x, y) => (x > 160 && x < 310 && y > 60 && y < 210 ? 255 : 0))
      const lens = lensFrom({ ...lensDefaults, auto: false, focus: 52 }, depth, matte)
      const source = new ImageData(w, h)
      for (let i = 0; i < source.data.length; i += 4) {
        source.data[i] = i % 255
        source.data[i + 1] = 64
        source.data[i + 2] = Math.floor(i / 53) % 252
        source.data[i + 3] = 255
      }
      const times: number[] = []
      for (let run = 0; run < 4; run++) {
        const start = performance.now()
        const out = blurLens(source, lens)
        if (run) times.push(performance.now() - start)
        assert.notEqual(out, source)
        assert.equal(red(out, w / 2, h / 2), red(source, w / 2, h / 2))
      }
      console.log('镜头虚化', w, h, Math.round(times.sort((a, b) => a - b)[1]), 'ms')
    }
  })
}
