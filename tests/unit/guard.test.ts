import assert from 'node:assert/strict'
import test from 'node:test'
import {
  guardDefaults,
  guardConfig,
  manualWarpSampler,
  paintGuard,
  reshape,
  showGuard,
  transformGuard,
  type GuardEdit,
} from '../../src/engine/guard/index.ts'
import { contour } from '../../src/engine/guard/mask.ts'
import { alphaReader, movedContour } from '../../src/engine/guard/coverage.ts'
import { blank } from '../../src/core/model.ts'
import { canShapeWindow, windowSampler } from '../../src/engine/portrait/shapeWindow.ts'
import { sculpt, sampleWarp } from '../../src/engine/portrait/shape.ts'
import { previewMesh } from '../../src/engine/portrait/previewMesh.ts'
import { liquify, previewLiquify } from '../../src/engine/liquify.ts'
import { portraitDefaults, type Point } from '../../src/engine/portrait/types.ts'
import { applyBackdrop, backgroundDefaults, type BackgroundEdit } from '../../src/engine/masks/backdrop.ts'
import { packImage } from '../../src/engine/masks/backgroundImage.ts'
import { pack, unpack } from '../../src/engine/masks/raster.ts'
import { installImageData } from '../fixtures/imageData.ts'

installImageData()

// Distinct, high-contrast door jamb and shelves beside a movable subject.
const width = 212,
  height = 150
const offset = (x: number, y: number) => 4 * (x + width * y)
const px = (image: ImageData, x: number, y: number) => [
  ...image.data.subarray(offset(x, y), offset(x, y) + 4),
]
const warp = [{ x: 72 / width, y: 72 / height, r: 58 / width, dx: 14 / width, dy: 0 }]
const face: Point[] = Array(478)
for (const [id, x, y] of [
  [10, 106, 23],
  [152, 106, 126],
  [234, 72, 75],
  [454, 140, 75],
  [132, 72, 78],
  [361, 140, 78],
]) {
  face[id] = { x: (x + 0.5) / width, y: (y + 0.5) / height }
}
const faces = [{ points: face, params: { ...portraitDefaults, slimFace: 100, slimFaceRight: 100 } }]
function scene() {
  const input = new ImageData(width, height)
  const wall = new ImageData(width, height)
  const silhouette = new ImageData(width, height)
  const mask = new Uint8Array(width * height)
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const i = offset(x, y)
      const line = (x >= 63 && x < 66) || (x >= 145 && x < 148) || (y >= 65 && y < 68)
      const person = x >= 72 && x <= 140 && y >= 15 && y < 134
      const bg = line ? [32, 49, 56, 255] : [183, 196, 215, 255]
      const fg = [215 + (x % 18), 100 + (y % 12), 48, 255]
      wall.data.set(bg, i)
      input.data.set(person ? fg : bg, i)
      if (person) {
        silhouette.data.set(fg, i)
        mask[i / 4] = 255
      }
    }
  const guard: GuardEdit = { ...guardDefaults, matte: pack(width, height, 1, mask) }
  return { input, guard, wall, silhouette }
}

test('原寸人像视口按整图网格采样，跨块边界、保护与冻结和完整渲染逐通道一致', () => {
  const { input, guard } = scene()
  const base = { ...blank(), portrait: {
    landmarks: { faces: [face], bodies: [] }, values: {}, manual: [], people: {}, bodies: {},
  } }
  const view = { x: 64, y: 43, w: 83, h: 69 }
  function region(source: ImageData, x: number, y: number, w: number, h: number) {
    const pixels = new ImageData(w, h)
    for (let j = 0; j < h; j++)
      pixels.data.set(source.data.subarray(offset(x, y + j), offset(x + w, y + j)), j * w * 4)
    return pixels
  }
  const crop = (image: ImageData) => region(image, view.x, view.y, view.w, view.h)
  const mask = new Uint8Array(width * height)
  for (let y = 70; y < 83; y++) mask.fill(255, offset(75, y) / 4, offset(81, y) / 4)
  for (const lock of [undefined, guard, { ...guard, freeze: pack(width, height, 1, mask) }]) {
    const edit = { ...base, guard: lock,
      portrait: { ...base.portrait, values: { slimFace: 100, slimFaceRight: 100 } } }
    assert.ok(canShapeWindow(base, edit))
    assert.ok(canShapeWindow(blank(), edit))
    assert.ok(!canShapeWindow(edit, edit))
    assert.ok(!canShapeWindow(base, { ...edit, warps: warp }))
    assert.ok(!canShapeWindow(base, { ...edit, values: { ...edit.values, exposure: 1 } }))
    const sample = windowSampler(width, height, lock, (x, y, w, h) => region(input, x, y, w, h))
    for (const value of [100, 35, 0]) {
      const dst = crop(input)
      const values = { slimFace: value, slimFaceRight: value }
      const current = { ...edit, portrait: { ...edit.portrait, values } }
      const subjects = [{ points: face, params: { ...portraitDefaults, ...values } }]
      Array.from(sample(view, current, dst))
      if (value) assert.notDeepEqual(dst, crop(input))
      const full = reshape(input, subjects, [], [], lock)
      assert.deepEqual(dst, crop(full))
      assert.deepEqual(reshape(input, subjects, [], [], lock, undefined, true), full)
    }
  }
})

test('拖动网格与完整人像逐通道一致，软边及冻结区域由原保护算法补点', () => {
  const { guard, input: small } = scene()
  const input = new ImageData(width * 2, height * 2)
  for (let i = 0; i < input.data.length; i += 4) {
    input.data[i] = (i * 37) % 251
    input.data[i + 1] = (i * 13) % 239
    input.data[i + 3] = 255
  }
  const matte = unpack(guard.matte).slice(), freeze = new Uint8Array(width * height)
  for (let y = 48; y < 101; y++) {
    matte[y * width + 72] = 127
    freeze.fill(255, y * width + 132, y * width + 138)
  }
  const lock = { ...guard, matte: pack(width, height, 1, matte), freeze: pack(width, height, 1, freeze) }
  const values = { slimFace: 100, slimFaceRight: 100, lowerFace: 80 }
  const portrait = { landmarks: { faces: [face], bodies: [] }, values, manual: [], people: {}, bodies: {} }
  const frozen = { ...guard, freeze: pack(1, 1, 1, Uint8Array.of(255)) }
  const unexpected = () => assert.fail('不应发出网格或补点')
  assert.equal(previewMesh(small, { ...blank(), portrait }, unexpected, unexpected), false)
  assert.equal(previewMesh(input, { ...blank(), portrait, guard: frozen }, unexpected, unexpected), false)
  for (const guard of [undefined, lock, { ...lock, strength: 45 }]) {
    const dst = input.data.slice()
    const { width: w, height: h } = input
    let cells = 0, points = 0
    const ok = previewMesh(input, { ...blank(), portrait, guard }, (x, y, step, a, b, k) => {
      cells++
      for (let py = Math.max(0, Math.ceil(y)); py < Math.min(h, y + step); py++) {
        const t = (py - y) / step
        const at = (i: number) => a[i] + (b[i] - a[i]) * t
        for (let px = Math.max(0, Math.ceil(x)); px < Math.min(w, x + step); px++) {
          const shift = (i: number) => at(i) + (at(i + 2) - at(i)) / step * (px - x)
          const sx = px - shift(k), sy = py - shift(k + 1)
          if (guard && Math.abs(px - sx) + Math.abs(py - sy) < 1 / 512) continue
          sampleWarp(input, dst, 4 * (py * w + px), sx, sy)
        }
      }
    }, (x, y, rgba) => {
      points++
      dst.set(rgba, 4 * (y * w + x))
    })
    assert.ok(ok && cells > 0)
    assert.equal(points > 0, !!guard)
    const full = reshape(input, [{ points: face, params: { ...portraitDefaults, ...values } }], [], [], guard)
    assert.deepEqual(dst, full.data)
  }
})

test('关闭、零强度或无形变时保留原来的逐像素逻辑，蒙版和源图只读', () => {
  const { input, guard } = scene()
  const before = input.data.slice()
  const mask = unpack(guard.matte).slice()
  const previous = liquify(sculpt(input, faces, []), warp)
  for (const disabled of [undefined, { ...guard, enabled: false }, { ...guard, strength: 0 }]) {
    assert.deepEqual(reshape(input, faces, [], warp, disabled), previous)
  }
  assert.equal(reshape(input, [], [], [], guard), input)
  assert.deepEqual(reshape(input, [], [], warp, { ...guard, manual: false }), liquify(input, warp))
  assert.deepEqual(input.data, before)
  assert.deepEqual(unpack(guard.matte), mask)
})

test('手动液化不弯曲门框，人物仍移动，露出的墙面与横向线条延续', () => {
  const { input, guard, wall } = scene()
  const normal = liquify(input, warp)
  const result = reshape(input, [], [], warp, guard)
  assert.notDeepEqual(px(normal, 64, 72), px(wall, 64, 72))
  for (let y = 0; y < height; y++)
    for (let x = 0; x < 72; x++) {
      assert.deepEqual(px(result, x, y), px(input, x, y))
    }
  for (let y = 62; y < 80; y++) {
    assert.deepEqual(px(result, 76, y), px(wall, 76, y), '露出区 y=' + y)
    assert.deepEqual(px(result, 94, y), px(normal, 94, y))
  }
  assert.notDeepEqual(px(result, 76, 70), px(input, 76, 70))
})

test('中间档按采样位置插值，墙线只移动一半，不产生第二道半透明边缘', () => {
  const { input, guard } = scene()
  const middle = reshape(input, [], [], warp, { ...guard, strength: 50 })
  const isDark = (image: ImageData, x: number) => px(image, x, 72)[0] < 112
  const line = (pic: ImageData) => Array.from({ length: 30 }, (_, i) => i + 51).filter((x) => isDark(pic, x))
  const moved = line(liquify(input, warp)),
    mid = line(middle),
    locked = line(reshape(input, [], [], warp, guard))
  assert.ok(locked[0] < mid[0] && mid[0] < moved[0])
  assert.equal(mid.at(-1)! - mid[0] + 1, mid.length)
})

test('先自动瘦脸再向外推，第二遍依据新轮廓，不能拉出原来的脸颊或墙线', () => {
  const { input, guard } = scene()
  const outward = [{ ...warp[0], dx: -8 / width }]
  const shape = reshape(input, faces, [], [], guard)
  const combined = reshape(input, faces, [], outward, guard)
  assert.ok(px(shape, 72, 78)[0] < 200)
  assert.ok(px(combined, 72, 78)[0] > 200)
  assert.deepEqual(px(combined, 61, 78), px(input, 61, 78))
  assert.deepEqual(px(combined, 64, 78), px(input, 64, 78))
  assert.deepEqual(reshape(input, faces, [], outward, { ...guard, manual: false }), liquify(shape, outward))
})

test('独立冻结区锁住局部与源采样，解冻只改变锁，不擦除自动人物选区', () => {
  const { input, guard } = scene()
  const points = [{ x: 73 / width, y: 72 / height, r: 19 / width }]
  const fixed = paintGuard(guard, { points, mode: 'add' }, true)
  const out = reshape(input, faces, [], warp, fixed)
  assert.equal(fixed.matte, guard.matte)
  assert.deepEqual(px(out, 72, 72), px(input, 72, 72))
  assert.notDeepEqual(px(out, 140, 78), px(input, 140, 78))
  assert.notDeepEqual(px(showGuard(input, fixed, true), 73, 72), px(input, 73, 72))
  assert.deepEqual(px(showGuard(input, fixed, true), 130, 72), px(input, 130, 72))
  const erased = paintGuard(fixed, { points: [{ ...points[0], r: 30 / width }], mode: 'remove' }, true)
  assert.equal(erased.freeze, undefined)
  assert.deepEqual(reshape(input, faces, [], warp, erased), reshape(input, faces, [], warp, guard))
  const corrected = paintGuard(fixed, { points, mode: 'remove' })
  assert.equal(corrected.freeze, fixed.freeze)
  assert.notDeepEqual(corrected.matte, fixed.matte)
  assert.deepEqual(guardConfig(corrected), guardDefaults)
  assert.equal(showGuard(input, guard, true), input)
})

test('扩大或缩小修复范围只改有效蒙版，旋转和翻转保持两张局部图一致', () => {
  const { guard } = scene()
  const fixed = paintGuard(guard, { points: [{ x: 0.13, y: 0.32, r: 0.05 }], mode: 'add' }, true)
  const first = unpack(fixed.matte).slice()
  const widened = contour({ ...fixed, range: 100 })
  const narrow = contour({ ...fixed, range: -100 })
  assert.ok(widened[offset(72, 70) / 4] < first[offset(72, 70) / 4])
  assert.ok(narrow[offset(71, 70) / 4] > first[offset(71, 70) / 4])
  assert.deepEqual(unpack(fixed.matte), first)
  let x = fixed
  for (let i = 0; i < 4; i++) x = transformGuard(x, true)
  x = transformGuard(transformGuard(x, false), false)
  assert.deepEqual(x, fixed)
  assert.throws(
    () => showGuard(scene().input, { ...guard, matte: pack(1, 1, 2, Uint8Array.of(1, 2)) }),
    /单通道/,
  )
})

test('纯色、渐变、背景图片从未遮挡底板取样，透明底随形变移动且无多余色边', () => {
  const { input, guard } = scene()
  const texture = new ImageData(33, 45)
  for (let i = 0; i < texture.data.length; i += 4)
    texture.data.set([(i * 19) % 256, i % 250, (i * 7) % 255, 255], i)
  const photo = packImage(texture)
  const allBackground = pack(1, 1, 1, Uint8Array.of(0))
  for (const mode of ['solid', 'image', 'gradient', 'transparent'] as const) {
    const bg: BackgroundEdit = {
      ...backgroundDefaults,
      angle: 27,
      mode,
      matte: guard.matte,
      image: photo,
      imageScale: 138,
      imageX: 12,
      imageY: -15,
    }
    const full = applyBackdrop(input, { ...bg, matte: allBackground })
    const src = applyBackdrop(input, bg)
    const moved = reshape(src, [], [], warp, guard, bg)
    for (let y = 62; y < 81; y++)
      for (let x = 70; x < 82; x++) {
        assert.deepEqual(px(moved, x, y), px(full, x, y), mode + ' ' + x + '/' + y)
      }
  }
})

test('小蒙版在画幅边缘按像素中心取样，跨越稀疏瓦片时连续', () => {
  const mask = pack(2, 1, 1, Uint8Array.of(0, 255))
  const raw = alphaReader(mask, 128, 80)
  assert.equal(raw(-5, 0), 0)
  assert.equal(raw(63.5, 40), 0.5)
  assert.equal(raw(129, 5), 1)
  const state = movedContour(128, 80, raw)
  state.remember(63, 63, 0)
  state.remember(64, 63, 1)
  assert.equal(state.sample(63.5, 63), 0.5)
  assert.equal(state.sample(63, 64), raw(63, 64))
  assert.equal(state.sample(127, 79), 1)
})

test('pure manual preview restores only dirty rows with existing soft guard and freeze sampler', () => {
  const { input, guard } = scene()
  const matte = unpack(guard.matte).slice(), freeze = new Uint8Array(width * height)
  for (let y = 48; y < 101; y++) {
    matte[y * width + 72] = 127
    freeze.fill(255, y * width + 132, y * width + 138)
  }
  const frozen = { ...guard, matte: pack(width, height, 1, matte), freeze: pack(width, height, 1, freeze) }
  const cache = previewLiquify()
  const history = warp.slice()
  for (const lock of [undefined, frozen, { ...frozen, strength: 45 }, guard, { ...guard, enabled: false }]) {
    for (let i = 0; i < 5; i++) {
      history.push({ x: (72 + i * 5) / width, y: (38 + i * 15) / height,
        r: 15 / width, dx: 8 / width, dy: -2 / height })
      assert.deepEqual(cache.render(input, history, manualWarpSampler(input, lock), lock),
        reshape(input, [], [], history, lock))
    }
  }
})
