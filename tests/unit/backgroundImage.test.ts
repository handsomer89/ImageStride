import assert from 'node:assert/strict'
import test from 'node:test'
import { applyBackdrop, backgroundDefaults } from '../../src/engine/masks/backdrop.ts'
import {
  backdropConfig,
  paintMatte,
  transformBackdrop,
  withoutImage,
  type PhotoBackdrop,
} from '../../src/engine/masks/background.ts'
import { imageDefaults, packImage } from '../../src/engine/masks/backgroundImage.ts'
import { pack, unpack } from '../../src/engine/masks/raster.ts'
import { parsePresetFile, serializePreset } from '../../src/core/presetFiles.ts'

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

function image(w: number, h: number, color: (x: number, y: number) => number[] = () => [240, 30, 80, 255]) {
  const img = new ImageData(w, h)
  for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i += 4) img.data.set(color(x, y), i)
  return img
}
function pixel(img: ImageData, x: number, y = 0) {
  const i = (y * img.width + x) * 4
  return [...img.data.subarray(i, i + 4)]
}
function edit(src: ImageData, config: Partial<PhotoBackdrop> = {}): PhotoBackdrop {
  return {
    ...backgroundDefaults,
    ...imageDefaults,
    quality: 'matte',
    mode: 'image',
    clean: 0,
    color: '#000000',
    matte: pack(1, 1, 1, Uint8Array.of(0)),
    image: packImage(src),
    ...config,
  }
}

test('背景照片只保留预乘像素，透明区露出衬底色，前景和原片透明度保留', () => {
  const back = image(
    4,
    1,
    (x) =>
      [
        [255, 0, 0, 0],
        [0, 255, 0, 128],
        [0, 0, 255, 255],
        [0, 255, 255, 255],
      ][x],
  )
  const src = image(4, 1, () => [240, 30, 80, 202])
  const bg = edit(back, { color: '#102030', matte: pack(4, 1, 1, Uint8Array.of(0, 0, 128, 255)) })
  assert.equal(bg.image!.planes, 4)
  assert.deepEqual(Object.keys(bg.image!).sort(), ['h', 'payload', 'planes', 'w'])
  assert.equal(unpack(bg.image!)[0], 0)
  const result = applyBackdrop(src, bg)
  assert.deepEqual(pixel(result, 0), [16, 32, 48, 202])
  assert.deepEqual(pixel(result, 1), [8, 144, 24, 202])
  assert.deepEqual(pixel(result, 2), [120, 15, 167, 202])
  assert.deepEqual(pixel(result, 3), [240, 30, 80, 202])
  assert.deepEqual(pixel(src, 0), [240, 30, 80, 202])
  assert.deepEqual(pixel(back, 0), [255, 0, 0, 0])
  assert.deepEqual(applyBackdrop(src, bg, true).data, applyBackdrop(src, { ...bg, mode: 'solid' }, true).data)
})

test('放大透明素材时无隐藏红色光晕，拉伸不受之前的位置和比例影响', () => {
  const back = image(2, 1, (x) => (x ? [0, 0, 255, 255] : [255, 0, 0, 0]))
  const src = image(4, 1)
  const bg = edit(back, { imageFit: 'stretch', imageScale: 10, imageX: 100, imageY: -100 })
  const out = applyBackdrop(src, bg)
  assert.deepEqual(
    [0, 1, 2, 3].map((x) => pixel(out, x)),
    [0, 64, 191, 255].map((blue) => [0, 0, blue, 255]),
  )
})

test('居中对齐等比铺满，水平正值向右，垂直正值向下，越界显示衬底色', () => {
  const back = image(4, 2, (x, y) => [(x + 1) * 10, 60 + y * 80, 128, 255])
  const src = image(2, 2)
  const bg = edit(back)
  assert.deepEqual(pixel(applyBackdrop(src, bg), 0), [20, 60, 128, 255])
  assert.deepEqual(pixel(applyBackdrop(src, bg), 1, 1), [30, 140, 128, 255])
  assert.deepEqual(pixel(applyBackdrop(src, { ...bg, imageX: 50 }), 0), [10, 60, 128, 255])
  assert.deepEqual(pixel(applyBackdrop(src, { ...bg, imageX: -50 }), 1), [40, 60, 128, 255])
  const down = applyBackdrop(src, { ...bg, imageY: 100 })
  assert.deepEqual(pixel(down, 0), [0, 0, 0, 255])
  assert.deepEqual(pixel(down, 0, 1), [20, 60, 128, 255])
  const up = applyBackdrop(src, { ...bg, imageY: -100 })
  assert.deepEqual(pixel(up, 0, 0), [20, 140, 128, 255])
  assert.deepEqual(pixel(up, 0, 1), [0, 0, 0, 255])
})

test('背景缩小留出边界，亚像素移动平滑，异常数值回到可用范围', () => {
  const bg = edit(image(4, 4, () => [200, 120, 30, 255]))
  const src = image(4, 4)
  const small = applyBackdrop(src, { ...bg, imageScale: 50 })
  assert.deepEqual(pixel(small, 0, 1), [0, 0, 0, 255])
  assert.deepEqual(pixel(small, 1, 1), [200, 120, 30, 255])
  assert.deepEqual(pixel(small, 2, 2), [200, 120, 30, 255])
  assert.deepEqual(pixel(small, 2, 3), [0, 0, 0, 255])
  assert.deepEqual(pixel(applyBackdrop(src, { ...bg, imageX: 25 }), 0, 0), [100, 60, 15, 255])
  assert.deepEqual(
    applyBackdrop(src, { ...bg, imageScale: NaN, imageY: Infinity }).data,
    applyBackdrop(src, bg).data,
  )
  assert.deepEqual(
    applyBackdrop(src, { ...bg, imageScale: -1 }).data,
    applyBackdrop(src, { ...bg, imageScale: 10 }).data,
  )
})

test('大幅缩小按像素覆盖率预滤，细密纹理不产生抽样混叠', () => {
  const bg = edit(image(90, 60, (x, y) => [x % 3 === 1 ? 255 : 0, y % 3 === 1 ? 255 : 0, (x % 2) * 255, 255]))
  const src = image(3, 2)
  const output = applyBackdrop(src, bg)
  for (let y = 0; y < 2; y++)
    for (let x = 0; x < 3; x++) assert.deepEqual(pixel(output, x, y), [85, 85, 128, 255])
  assert.deepEqual(applyBackdrop(src, bg).data, output.data)
  const stretch = applyBackdrop(image(2, 60), { ...bg, imageFit: 'stretch' })
  assert.deepEqual(pixel(stretch, 0, 0), [85, 0, 125, 255])
  assert.deepEqual(pixel(stretch, 1, 1), [85, 255, 130, 255])
})

function turn(src: ImageData, rotate: boolean) {
  const { width: w, height: h } = src
  return rotate
    ? image(h, w, (x, y) => pixel(src, y, h - x - 1))
    : image(w, h, (x, y) => pixel(src, w - x - 1, y))
}
test('非整数缩小比例下，先转图再合成与先合成再转图一致', () => {
  for (const [w, h] of [
    [103, 61],
    [24, 23],
  ]) {
    const src = image(28, 44)
    const back = image(w, h, (x, y) => [0, 1, 2, 3].map((k) => (((y * w + x) * 4 + k) * 13 + 27) % 256))
    for (const imageScale of [11, 40, 98]) {
      const bg = edit(back, { imageScale, imageX: -30, imageY: 40, color: '#438edb' })
      const before = applyBackdrop(turn(src, true), transformBackdrop(bg, true))
      const after = turn(applyBackdrop(src, bg), true)
      assert.deepEqual(before.data, after.data)
    }
  }
})
test('旋转和镜像同时变换素材、偏移量和蒙版，往返操作不损失像素', () => {
  const src = image(7, 4, (x, y) => [40 * x, 50 * y, 100, 180])
  const back = image(5, 3, (x, y) => [40 * x, 40 * y, 50 + 20 * x, 255 - 20 * x - 10 * y])
  const bg = edit(back, {
    imageScale: 85,
    imageX: 21,
    imageY: -36,
    matte: pack(2, 3, 1, Uint8Array.of(2, 38, 144, 163, 242, 255)),
  })
  for (const rotate of [true, false]) {
    const result = transformBackdrop(bg, rotate)
    const expected = turn(applyBackdrop(src, bg), rotate)
    const actual = applyBackdrop(turn(src, rotate), result)
    assert.ok(actual.data.every((v, i) => Math.abs(v - expected.data[i]) <= 1))
    let restored = result
    for (let i = 1; i < (rotate ? 4 : 2); i++) restored = transformBackdrop(restored, rotate)
    assert.deepEqual(restored, bg)
  }
})

test('配置始终剥离照片和蒙版，其他模式保持原有预设格式，笔刷不复制照片', () => {
  const bg = edit(image(2, 2), { imageScale: 177, imageX: -32, imageY: 15 })
  const config = backdropConfig(bg)
  assert.equal(config.mode, 'image')
  assert.equal(config.imageScale, 177)
  assert.doesNotMatch(JSON.stringify(config), /"(image|matte|payload)":/)
  const original = { ...backgroundDefaults, quality: 'matte', clean: 0, color: '#000000' }
  for (const mode of ['solid', 'transparent', 'blur', 'gradient'] as const) {
    const background = backdropConfig({ ...bg, mode })
    assert.deepEqual(background, { ...original, mode })
    const saved = serializePreset({ name: '换底', values: {}, background })
    assert.deepEqual(parsePresetFile('background.islook', saved).preset.background, background)
  }
  assert.throws(() => serializePreset({ name: '换图', values: {}, background: config }))
  assert.deepEqual(withoutImage(bg), { ...original, matte: bg.matte })
  const next = paintMatte(bg, { mode: 'add', points: [{ x: 0.5, y: 0.5, r: 1 }] })
  assert.equal(next.image, bg.image)
  assert.equal(unpack(bg.matte)[0], 0)
  assert.equal(unpack(next.matte)[0], 255)
})

test('无效素材通道拒绝渲染，其他模式和蒙版叠加不读取停用的图片', () => {
  const src = image(2, 2)
  const bg = edit(src, { image: pack(1, 1, 1, Uint8Array.of(0)) })
  assert.throws(() => applyBackdrop(src, bg), /四通道/)
  assert.doesNotThrow(() => applyBackdrop(src, bg, true))
  assert.doesNotThrow(() => applyBackdrop(src, { ...bg, mode: 'gradient' }))
})
