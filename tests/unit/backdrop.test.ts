import assert from 'node:assert/strict'
import test from 'node:test'
import { prepareBackdrop } from '../../src/engine/generation/backdrop.ts'
import {
  applyBackdrop,
  backgroundDefaults,
  type BackgroundSettings,
} from '../../src/engine/masks/backdrop.ts'
import { pack, unpack } from '../../src/engine/masks/raster.ts'

class Pixels {
  width: number
  height: number
  data: Uint8ClampedArray
  constructor(width: number, height: number) {
    this.width = width
    this.height = height
    this.data = new Uint8ClampedArray(width * height * 4)
  }
}
Object.assign(globalThis, { ImageData: Pixels })

function image(w: number, h: number, color: number[]) {
  const p = new ImageData(w, h)
  for (let i = 0; i < w * h; i++) p.data.set(color, 4 * i)
  return p
}

function pixel(p: ImageData, x: number, y = 0) {
  const i = (y * p.width + x) * 4
  return Array.from(p.data.subarray(i, i + 4))
}

function options(mask: number[], params: Partial<BackgroundSettings> = {}, w = mask.length) {
  return {
    ...backgroundDefaults,
    color: '#000000',
    second: '#ffffff',
    clean: 0,
    ...params,
    matte: pack(w, mask.length / w, 1, Uint8Array.from(mask)),
  }
}

test('纯色只覆盖背景，保留渐变透明度和原图 alpha，不改写原图与蒙版', () => {
  const src = image(4, 1, [200, 100, 20, 123])
  src.data.set([5, 7, 10, 0], 12)
  const before = src.data.slice()
  const bg = options([0, 128, 255, 0], { color: '#0a325a' })
  const out = applyBackdrop(src, bg)
  assert.deepEqual(pixel(out, 0), [10, 50, 90, 123])
  assert.deepEqual(pixel(out, 1), [105, 75, 55, 123])
  assert.deepEqual(pixel(out, 2), pixel(src, 2))
  assert.deepEqual(pixel(out, 3), pixel(src, 3))
  assert.deepEqual(src.data, before)
  assert.deepEqual(Array.from(unpack(bg.matte)), [0, 128, 255, 0])
})

test('半透明发丝用非预乘颜色写入 PNG，输出透明度按原始 alpha 相乘', () => {
  const src = image(5, 1, [245, 51, 12, 128])
  const out = applyBackdrop(src, options([0, 26, 128, 192, 255], { mode: 'transparent' }))
  assert.deepEqual(pixel(out, 0), [0, 0, 0, 0])
  assert.deepEqual(pixel(out, 1), [245, 51, 12, 13])
  assert.deepEqual(pixel(out, 2), [245, 51, 12, 64])
  assert.deepEqual(pixel(out, 3), [245, 51, 12, 96])
  assert.deepEqual(pixel(out, 4), pixel(src, 4))
})

test('蒙版按像素中心插值，放大时轮廓不出现台阶，反复渲染结果稳定', () => {
  const src = image(4, 1, [20, 20, 20, 255])
  const bg = options([0, 255], { mode: 'transparent' })
  const out = applyBackdrop(src, bg)
  assert.deepEqual(
    [0, 1, 2, 3].map((x) => pixel(out, x)[3]),
    [0, 64, 191, 255],
  )
  assert.deepEqual(applyBackdrop(src, bg).data, out.data)
})

test('渐变轴 0° 自上而下，+90° 从右到左，旋转后两端颜色不丢失', () => {
  const src = image(7, 3, [8, 12, 31, 255])
  const ramp = (angle: number) => applyBackdrop(src, options([0], { mode: 'gradient', angle }))
  const vertical = ramp(0)
  assert.equal(pixel(vertical, 6, 0)[0], 0)
  assert.equal(pixel(vertical, 1, 1)[0], 128)
  assert.equal(pixel(vertical, 0, 2)[0], 255)
  assert.equal(pixel(ramp(90), 0, 2)[0], 255)
  assert.equal(pixel(ramp(-90), 0, 2)[0], 0)
  assert.equal(pixel(ramp(180), 0, 2)[0], 0)
  assert.equal(pixel(ramp(45), 6, 0)[0], 0)
  assert.equal(pixel(ramp(45), 0, 2)[0], 255)
})

test('红色遮罩只覆盖前景，忽略全部背景颜色与透明导出选项', () => {
  const src = image(3, 1, [90, 105, 40, 200])
  const bg = options([0, 128, 255], { mode: 'transparent', clean: 100 })
  const overlay = applyBackdrop(src, bg, true)
  assert.deepEqual(pixel(overlay, 0), pixel(src, 0))
  assert.equal(pixel(overlay, 1)[3], 200)
  assert.ok(pixel(overlay, 2)[0] > pixel(overlay, 1)[0])
  assert.ok(pixel(overlay, 1)[0] > pixel(overlay, 0)[0])
  for (const mode of ['solid', 'blur', 'gradient'] as const) {
    assert.deepEqual(applyBackdrop(src, { ...bg, mode }, true).data, overlay.data)
  }
})

test('正边缘向外扩展，负边缘向内收缩，羽化不改变常量蒙版', () => {
  const src = image(9, 9, [80, 90, 150, 255])
  const square = Array.from({ length: 81 }, (_, i) =>
    Math.abs((i % 9) - 4) <= 2 && Math.abs(Math.floor(i / 9) - 4) <= 2 ? 255 : 0,
  )
  const bg = options(square, { mode: 'transparent' }, 9)
  const expanded = applyBackdrop(src, { ...bg, edge: 100 })
  const contracted = applyBackdrop(src, { ...bg, edge: -100 })
  const feather = applyBackdrop(src, { ...bg, softness: 100 })
  assert.equal(pixel(expanded, 1, 4)[3], 255)
  assert.equal(pixel(expanded, 4, 7)[3], 255)
  assert.equal(pixel(contracted, 4, 2)[3], 0)
  assert.equal(pixel(contracted, 3, 4)[3], 255)
  assert.ok(pixel(feather, 4, 1)[3] > 0)
  assert.ok(pixel(feather, 4, 2)[3] < 255)
  assert.equal(pixel(feather, 1, 4)[3], pixel(feather, 7, 4)[3])
  const flat = options([86], { mode: 'transparent', softness: 100, edge: -100 })
  assert.equal(pixel(applyBackdrop(src, flat), 8, 8)[3], 86)
})

test('边缘去色从附近背景估计混入量，压制绿边且不改动实心前景', () => {
  // Green over a black subject at 50% coverage. Decontamination should
  // recover the original black without thinning the hair.
  const src = image(9, 1, [0, 255, 0, 255])
  src.data.set([0, 127, 0, 255], 4 * 4)
  for (let i = 5; i < 9; i++) src.data.set([0, 0, 0, 255], 4 * i)
  const bg = options([0, 0, 0, 0, 128, 255, 255, 255, 255], { mode: 'transparent' })
  const raw = applyBackdrop(src, bg)
  const cleaned = applyBackdrop(src, { ...bg, clean: 100 })
  assert.equal(pixel(raw, 4)[1], 127)
  assert.equal(pixel(cleaned, 4)[1], 0)
  assert.equal(pixel(cleaned, 4)[3], 128)
  assert.deepEqual(pixel(cleaned, 5), pixel(src, 5))
  const onWhite = applyBackdrop(src, { ...bg, clean: 100, mode: 'solid', color: '#ffffff' })
  assert.deepEqual(pixel(onWhite, 4), [127, 127, 127, 255])
})

test('虚化时屏蔽前景和透明像素，人物两侧没有肤色光晕', () => {
  const src = image(125, 27, [17, 60, 150, 255])
  const mask = new Array<number>(src.width * src.height).fill(0)
  for (let y = 0; y < src.height; y++) {
    for (let x = 49; x <= 68; x++) {
      const i = y * src.width + x
      mask[i] = 255
      src.data.set([240, 166, 100, 255], i * 4)
    }
  }
  src.data.set([255, 0, 255, 0], 4 * 47)
  const bg = options(mask, { mode: 'blur', blur: 100, clean: 100 }, src.width)
  const out = applyBackdrop(src, bg)
  assert.deepEqual(out.data, src.data)
})

test('线性光虚化保留高光，强度为零完全绕过处理', () => {
  const src = image(80, 12, [0, 0, 0, 255])
  for (let i = 0; i < src.width * src.height; i += 2) src.data.set([255, 255, 255, 255], i * 4)
  const bg = options([0], { mode: 'blur', blur: 100 })
  assert.equal(applyBackdrop(src, { ...bg, blur: 0 }), src)
  assert.equal(applyBackdrop(src, options([255], { mode: 'blur' })), src)
  const out = applyBackdrop(src, bg)
  assert.ok(Math.abs(pixel(out, 40, 6)[0] - 188) < 2)
  assert.ok(Math.abs(pixel(out, 40, 6)[0] - pixel(out, 41, 6)[0]) < 3)
})

test('彩色背景下只弱化与背景近色的虚边，保留高反差细发和不透明主体', () => {
  const src = image(7, 1, [120, 160, 60, 255])
  src.data.set([12, 10, 7, 255], 3 * 4)
  const bg = options([0, 0, 130, 130, 255, 255, 255], { mode: 'transparent', clean: 100 })
  const out = applyBackdrop(src, bg)
  assert.ok(pixel(out, 2)[3] < 30)
  assert.equal(pixel(out, 3)[3], 130)
  assert.deepEqual(pixel(out, 4), pixel(src, 4))
  assert.equal(pixel(applyBackdrop(src, { ...bg, clean: 0 }), 2)[3], 130)
})

test('降采样虚化不采集主体颜色，颠倒姿态后的背景也不会变黑', () => {
  for (const [w, h] of [
    [2400, 1],
    [1, 2400],
  ]) {
    const src = image(w, h, [22, 32, 62, 255])
    const mask = new Array<number>(2400).fill(0)
    for (let i = 688; i < 1862; i++) {
      mask[i] = 255
      src.data.set([250, 188, 122, 255], 4 * i)
    }
    const bg = options(
      mask.filter((_, i) => i % 2 === 0),
      { mode: 'blur', blur: 100 },
      w === 1 ? 1 : 1200,
    )
    const out = applyBackdrop(src, bg)
    for (let i = 0; i < 2400; i++) {
      if (Math.abs(i - 688) < 2 || Math.abs(i - 1862) < 2) continue
      assert.equal(out.data[4 * i], src.data[4 * i])
    }
  }
})

test('生成背景保留黑白、绿色和大面积半透明底板的 RGB，只将有效实色归为不透明', () => {
  const src = image(15, 12, [8, 133, 252, 204])
  src.data.set([0, 255, 0, 255, 0, 0, 0, 247, 255, 255, 255, 253])
  const expected = src.data.slice()
  for (let i = 3; i < expected.length; i += 4) expected[i] = 255
  prepareBackdrop(src.data, src.width, src.height)
  assert.deepEqual(src.data, expected)
  prepareBackdrop(src.data, src.width, src.height)
  assert.deepEqual(src.data, expected)
})

test('生成背景只用缺口周边的实色向内修补，忽略透明黑底和隐藏的有色像素', () => {
  const src = image(12, 12, [21, 143, 253, 255])
  const expected = src.data.slice()
  for (let y = 4; y < 7; y++)
    for (let x = 4; x < 7; x++)
      src.data.set(x === y ? [0, 0, 0, 0] : [255, 0, 77, 26], 4 * (y * src.width + x))
  // A hole on the left edge must not pick up the right edge of the preceding row.
  src.data.set([250, 35, 21, 255], 44)
  expected.set([250, 35, 21, 255], 44)
  src.data.set([0, 0, 0, 0], 48)
  prepareBackdrop(src.data, src.width, src.height)
  assert.deepEqual(src.data, expected)
})

test('生成背景的相向填补平滑过渡，原有边界色保持精确', () => {
  const src = image(7, 1, [10, 100, 150, 255])
  src.data.fill(0, 8, 20)
  src.data.set([210, 100, 150, 255, 210, 100, 150, 255], 20)
  prepareBackdrop(src.data, src.width, src.height)
  const red = [10, 10, 35, 110, 185, 210, 210]
  red.forEach((r, x) => assert.deepEqual(pixel(src, x), [r, 100, 150, 255]))
})

test('生成背景拒绝透明空图、分散大面积缺失或过深的孔洞，失败不写回', () => {
  for (const mode of ['empty', 'scattered', 'deep']) {
    const src = image(64, 64, [22, 43, 65, 204])
    for (let i = 0; i < 64 * 64; i++) {
      const middle = Math.abs((i % 64) - 32) <= 3 && Math.abs(Math.floor(i / 64) - 32) <= 3
      if (mode === 'empty' || (mode === 'scattered' ? i % 4 === 0 : middle)) src.data[i * 4 + 3] = 0
    }
    const before = src.data.slice()
    assert.throws(() => prepareBackdrop(src.data, src.width, src.height), /重新生成/)
    assert.deepEqual(src.data, before)
  }
})

test('生成背景拒绝空画幅、非整数或错位的像素缓冲', () => {
  assert.throws(() => prepareBackdrop(new Uint8ClampedArray(0), 0, 0), /尺寸/)
  assert.throws(() => prepareBackdrop(new Uint8ClampedArray(12), 1.5, 2), /尺寸/)
  assert.throws(() => prepareBackdrop(new Uint8ClampedArray(12), 2, 2), /尺寸/)
})
