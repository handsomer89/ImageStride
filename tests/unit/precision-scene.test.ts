import assert from 'node:assert/strict'
import test from 'node:test'
import { PNG } from 'pngjs'
import { blank, type Edit } from '../../src/core/model.ts'
import { blurLens } from '../../src/engine/depth/bokeh.ts'
import { apertures, lensDefaults, lensFrom } from '../../src/engine/depth/lens.ts'
import { guardDefaults } from '../../src/engine/guard/index.ts'
import { applyLighting, lightKinds, lightPreset, lightingPreset } from '../../src/engine/lighting/index.ts'
import { applyBackdrop, backgroundDefaults } from '../../src/engine/masks/backdrop.ts'
import type { PhotoBackdrop } from '../../src/engine/masks/background.ts'
import { loadBackgroundMaster, withBackgroundMaster } from '../../src/engine/masks/backgroundMaster.ts'
import { pack } from '../../src/engine/masks/raster.ts'
import { renderCpu } from '../../src/engine/precision/cpu.ts'
import { renderPrecision } from '../../src/engine/precision/pipeline.ts'
import { applyScene, hasScene, unsupportedScene } from '../../src/engine/precision/scene.ts'
import type { LinearSurface, Rgb16 } from '../../src/engine/precision/surface.ts'
import { mesh } from '../fixtures/portrait.ts'

class Pixels {
  width: number
  height: number
  data: Uint8ClampedArray
  constructor(width: number, height: number) {
    this.width = width
    this.height = height
    this.data = new Uint8ClampedArray(4 * width * height)
  }
}
Object.assign(globalThis, { ImageData: Pixels })

const surface = (width: number, height: number, sample: (x: number, y: number, c: number) => number) => ({
  width, height,
  data: Uint16Array.from({ length: width * height * 3 }, (_, i) =>
    sample(Math.floor(i / 3) % width, Math.floor(i / (3 * width)), i % 3)),
})
const rgb = (image: Rgb16, pixel: number) => Array.from(image.data.subarray(pixel * 3, pixel * 3 + 3))
const map = (...values: number[]) => pack(values.length, 1, 1, Uint8Array.from(values))
const backdrop = (patch: Partial<PhotoBackdrop>): PhotoBackdrop => ({
  ...backgroundDefaults, matte: map(0), quality: 'matte', clean: 0, ...patch,
})
const lens = lensFrom({ ...lensDefaults, auto: false, focus: 50, strength: 92 }, map(0, 255))

function scene(source: Rgb16, patch: Partial<Edit>) {
  const edit = { ...blank(), ...patch }
  assert.ok(hasScene(edit))
  assert.equal(unsupportedScene(edit), undefined)
  const image = { ...source, data: source.data.slice() }
  applyScene(image, edit)
  return image
}

test('透明输出、缺失资源、未知灯光和损坏的景深数据不会悄悄丢失效果', () => {
  assert.equal(hasScene(blank()), false)
  for (const bg of [backdrop({ mode: 'transparent' }), backdrop({ mode: 'image' })])
    assert.equal(unsupportedScene({ ...blank(), background: bg }), 'background')
  const lighting = { ...lightingPreset('fill'), lights: [lightPreset('fill', { target: 'subject' })] }
  assert.equal(unsupportedScene({ ...blank(), lighting }), 'lighting')
  assert.equal(unsupportedScene({ ...blank(), lighting: lightingPreset('natural', true) }), 'lighting')
  const unknown = { ...lightingPreset('fill'), futureEffect: 1 }
  assert.equal(unsupportedScene({ ...blank(), lighting: unknown }), 'lighting')
  const paint = pack(1, 1, 2, Uint8Array.of(0, 255))
  assert.equal(unsupportedScene({ ...blank(), lens: { ...lens, paint } }), 'lens')
  const damaged = { ...lens, depth: { ...lens.depth, payload: 'bad!' } }
  assert.throws(() => scene(surface(1, 1, () => 0), { lens: damaged }))
})

test('换背景照片保留前景低位，半透明边缘直接使用 RGB16 与实际 8 位照片混合', () => {
  const subject = surface(3, 1, (x, _, k) => x * 19 + [41723, 51, 65251][k])
  const bg = [24, 76, 206]
  const result = scene(subject, { background: backdrop({
    mode: 'image', matte: map(255, 128, 0), image: pack(1, 1, 4, Uint8Array.of(...bg, 255)),
  }) })
  assert.deepEqual(rgb(result, 0), rgb(subject, 0))
  assert.deepEqual(rgb(result, 1), bg.map((n, k) => Math.round((257 * 127 * n + subject.data[k + 3] * 128) / 255)))
  assert.deepEqual(rgb(result, 2), bg.map(n => n * 257))
  const solid = scene(subject, { background: backdrop({ matte: map(255, 128, 0), color: '#184cce' }) })
  assert.deepEqual(solid.data, result.data)
})

test('渐变和原背景模糊保留暗部低位，线性卷积不混入明亮前景', () => {
  const source = surface(1025, 1, (x, _, k) => x < 512 ? [57, 16384, 65251][k] : 65535)
  const ramp = scene(source, { background: backdrop({
    mode: 'gradient', color: '#000000', second: '#ffffff', angle: -90,
  }) })
  assert.equal(new Set(ramp.data).size, source.width)
  const bg = backdrop({ mode: 'blur', blur: 100, matte: map(0, 0, 255, 255) })
  const blur = scene(source, { background: bg })
  assert.deepEqual(rgb(blur, 320), [57, 16384, 65251])
  assert.deepEqual(rgb(blur, 970), rgb(source, 970))
  const contrast = surface(256, 8, x => x % 2 ? 65535 : 0)
  const middle = scene(contrast, { background: { ...bg, matte: map(0) } })
  assert.ok(Math.abs(middle.data[128 * 3] - 48192) < 10)
})

test('背景去色边按原图低位计算，原蒙版与羽化边缘各自参与混合', () => {
  const source = surface(7, 1, x => x <= 2 ? 11231 : 22819)
  const settings = backdrop({ matte: map(0, 0, 0, 128, 255, 255, 255), clean: 50, color: '#000000' })
  const result = scene(source, { background: settings })
  assert.equal(result.data[9], Math.round((22819 * 128 + (22819 - 11231) * 127 / 2) / 255))
  const softened = scene(source, { background: { ...settings, softness: 20, edge: 15 } })
  assert.notDeepEqual(softened.data, result.data)
  assert.equal(softened.data.at(-1), source.data.at(-1))
})

test('主体补光、面部光和深度遮挡作用于原始低位，区域外逐码不变', () => {
  const input = surface(512, 256, (x, y) => 25112 + (x + 2 * y) % 128)
  const lighting = {
    ...lightingPreset('fill', true), depth: map(201, 64, 191), matte: map(255, 255, 0, 0),
    lights: [lightPreset('fill', { target: 'subject', color: '#ffffff' })],
  }
  const lit = scene(input, { lighting })
  assert.deepEqual(rgb(lit, 510), rgb(input, 510))
  const values = new Set<number>()
  for (let y = 32; y < 224; y++) for (let x = 8; x < 126; x++) {
    const i = (y * input.width + x) * 3
    if (lit.data[i] > input.data[i]) values.add(lit.data[i])
  }
  assert.ok(values.size > 2000)
  const portrait = { values: {}, people: {}, bodies: {}, manual: [], landmarks: { faces: [mesh()], bodies: [] } }
  const face = scene(input, { portrait, lighting: {
    ...lighting, lights: [lightPreset('spot', { target: 'faces' })],
  } })
  assert.deepEqual(rgb(face, 0), rgb(input, 0))
  assert.notDeepEqual(face.data, input.data)
})

test('保护主体、手绘对焦和暗部在超出散景网格的原片仍保留 RGB16 精度', () => {
  const input = surface(4096, 9, (x, _, k) =>
    x < 800 ? 65535 : x < 1800 ? 7 + k : 33111 + (x * 37 + k) % 91)
  const blurred = scene(input, { lens: {
    ...lens, depth: map(0), matte: map(0, 0, 0, 0, 0, 0, 255, 255), paint: map(128, 128, 128, 128, 0, 128, 128, 128),
  } })
  assert.deepEqual(rgb(blurred, 1300), [7, 8, 9])
  assert.deepEqual(rgb(blurred, 3700), rgb(input, 3700))
  assert.notDeepEqual(rgb(blurred, 2600), rgb(input, 2600))
  assert.ok(blurred.data[2600 * 3] >= 33111 && blurred.data[2600 * 3] <= 33201)
  const held = scene(input, { lens: { ...lens, paint: map(0) } })
  assert.deepEqual(held.data, input.data)
})

// Compare on a common representable input. No 8-bit samples are used to
// construct the separate dark, adjacent-code or protected-area tests above.
test('8 种光源、5 种光圈、背景与普通路径的显示语义一致', () => {
  const frame = surface(151, 89, (x, y, c) => 257 * (36 + (x * 2 + y + c * 53) % 177))
  const old = new ImageData(frame.width, frame.height)
  for (let i = 0; i < old.data.length / 4; i++) old.data.set([...rgb(frame, i).map(c => c / 257), 255], 4 * i)
  function compare(hd: Rgb16, legacy: ImageData, name: string) {
    let delta = 0
    for (let i = 0; i < hd.data.length; i++)
      delta = Math.max(delta, Math.abs(Math.round(hd.data[i] / 257) - legacy.data[Math.floor(i / 3) * 4 + i % 3]))
    assert.ok(delta <= 1, name + ' max error ' + delta)
  }
  for (const kind of lightKinds) {
    const lighting = { ...lightingPreset(kind, true), depth: map(10, 165, 255, 83, 7) }
    compare(scene(frame, { lighting }), applyLighting(old, lighting), kind)
  }
  for (const aperture of apertures) {
    const setting = { ...lens, aperture }
    compare(scene(frame, { lens: setting }), blurLens(old, setting), aperture)
  }
  for (const mode of ['solid', 'gradient', 'blur'] as const) {
    const background = backdrop({ mode, matte: map(0, 0, 128, 255), clean: 50, softness: 33 })
    compare(scene(frame, { background }), applyBackdrop(old, background), mode)
  }
})

test('旋转后依次应用背景、光影、景深和冻结液化，裁剪缩小时跨条带逐码一致', () => {
  const input: LinearSurface = { ...surface(144, 96, (x, y, k) => (x * 411 + y * 29 + k * 8009) % 65536),
    scale: 1, transfer: 'srgb' }
  const original = input.data.slice()
  const matte = map(255, 255, 0, 0)
  const turn = { ...blank(), rotation: 1, mirror: true }
  const edits = {
    background: backdrop({ mode: 'gradient', angle: 11, matte }),
    lighting: lightingPreset('flash'),
    lens: { ...lens, matte },
  }
  const deformation = {
    warps: [{ x: 0.4, y: 0.57, dx: 0.08, dy: -0.05, r: 0.32 }],
    guard: { ...guardDefaults, matte, freeze: map(255, 0, 0, 0) },
    crop: { x: 0.12, y: 0.19, w: 0.77, h: 0.73 },
  }
  let expected = renderCpu(input, turn, 0)
  for (const patch of [{ background: edits.background }, { lighting: edits.lighting }, { lens: edits.lens }])
    expected = scene(expected, patch)
  expected = renderCpu({ ...expected, scale: 1, transfer: 'srgb' }, { ...blank(), ...deformation }, 72)
  const edit = { ...turn, ...edits, ...deformation }
  assert.deepEqual(renderCpu(input, edit, 72, 1), expected)
  assert.deepEqual(renderCpu(input, edit, 72, 17), expected)
  assert.deepEqual(input.data, original)
})

test('异步后端选择保留原尺寸背景，缺失原图不能偷用预览，CPU 不跳过换背景', async () => {
  // Decode a real PNG. Emulate just the one-row, unscaled canvas readback.
  const pixels = Buffer.from([72, 11, 35, 255, 23, 109, 131, 255, 16, 254, 81, 255])
  const bytes = PNG.sync.write({ width: 3, height: 1, data: pixels })
  class Band {
    data?: Uint8ClampedArray
    getContext() { return this }
    drawImage(bitmap: PNG) { this.data = new Uint8ClampedArray(bitmap.data) }
    getImageData() { return { data: this.data } }
  }
  Object.assign(globalThis, {
    OffscreenCanvas: Band,
    createImageBitmap: async (blob: Blob) =>
      ({ ...PNG.sync.read(Buffer.from(await blob.arrayBuffer())), close() {} }),
  })
  const input: LinearSurface = { ...surface(3, 1, (_, __, k) => 15129 + k), scale: 1, transfer: 'srgb' }
  const image = {
    ...pack(1, 1, 4, Uint8Array.of(0, 0, 0, 255)),
    master: { width: 3, height: 1, id: '1'.repeat(64) },
  }
  const background = backdrop({ mode: 'image', image, matte: map(0, 0, 255) })
  const render = () => renderPrecision(input, { ...blank(), background })
  const png = await loadBackgroundMaster(background, async () => bytes)
  await assert.rejects(withBackgroundMaster(background, undefined, render))
  const full = await withBackgroundMaster(background, png, render)
  assert.deepEqual(full.backend, { kind: 'cpu', reason: 'effects' })
  assert.deepEqual(rgb(full.image, 1), [23 * 257, 109 * 257, 131 * 257])
  assert.deepEqual(rgb(full.image, 2), rgb(input, 2))
  assert.deepEqual(rgb((await render()).image, 1), [0, 0, 0])
})
