import assert from 'node:assert/strict'
import test from 'node:test'
import { blank, sizeOf, syncEdit, transform, type Crop, type Edit, type Photo } from '../../src/core/model.ts'
import {
  createLayer,
  duplicateLayer,
  hitLayer,
  prepareLayers,
  renderLayers,
  type Layer,
} from '../../src/engine/layers.ts'
import { imageGeometry, layerPoint, localPixel, photoFrame } from '../../src/engine/layerGeometry.ts'

const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-8, a + ' ≠ ' + b)
const full = { x: 0, y: 0, w: 1, h: 1 }
const image = (area: Crop | null = null): Layer => ({
  ...createLayer('image'),
  src: 'data:image/png;base64,dGVzdA==',
  size: 1,
  photoFrame: photoFrame(area),
})
function picture(layers: Layer[], crop: Crop | null = null): Photo {
  return {
    id: 'sample',
    name: 'scene',
    thumb: '',
    stars: 0,
    flag: false,
    exported: false,
    width: 1536,
    height: 1024,
    edit: { ...blank(), layers, crop },
  }
}

test('满幅透明层按原片双轴贴合，正方形裁剪后不缩短天空，普通物件按成片比例摆放', () => {
  const crop = { x: 1 / 6, y: 0, w: 2 / 3, h: 1 }
  const scene = image()
  const object = { ...createLayer('image'), size: 0.25 }
  for (const edge of [172, 1024, 2048, 4000]) {
    const sky = imageGeometry(scene, edge, edge, 1.498, crop)
    near(sky.x, edge / 2)
    near(sky.y, edge / 2)
    near(sky.w, edge * 1.5)
    near(sky.h, edge)
    near(localPixel(sky, 0, 0)!.x, 1 / 6)
    near(localPixel(sky, edge, edge)!.x, 5 / 6)
    const placed = imageGeometry(object, edge, edge, 2, crop)
    near(placed.w, edge * 0.25)
    near(placed.h, edge * 0.125)
    assert.equal(localPixel(placed, 1, 1), undefined)
  }
})

test('从局部画幅生成后改裁剪，各种旋转和镜像组合都能从显示坐标找回同一素材像素', () => {
  const area = { x: 0.125, y: 0.25, w: 0.75, h: 0.5 }
  const scene = image(area)
  const overlay = createLayer('image')
  const text = createLayer('text')
  for (const crop of [null, area, { x: 0.25, y: 0.125, w: 0.5, h: 0.75 }]) {
    for (const turns of [0, 1, 2, 3])
      for (const flip of [false, true]) {
        const photo = picture([scene, overlay, text], crop)
        let x = area.x + area.w * 0.375
        let y = area.y + area.h * 0.25
        if (flip) {
          photo.edit = transform(photo, false)
          x = 1 - x
        }
        for (let n = 0; n < turns; n++) {
          photo.edit = transform(photo, true)
          const old = x
          x = 1 - y
          y = old
        }
        assert.equal(photo.edit.layers![1], overlay)
        assert.equal(photo.edit.layers![2], text)
        const saved = JSON.parse(JSON.stringify(photo.edit)) as Edit
        const view = saved.crop ?? full
        const { width, height } = sizeOf(photo)
        const box = imageGeometry(saved.layers![0], width, height, 1.5, view)
        const uv = localPixel(box, ((x - view.x) * width) / view.w, ((y - view.y) * height) / view.h)
        assert.ok(uv)
        near(uv.x, 0.375)
        near(uv.y, 0.25)
      }
  }
  assert.deepEqual(scene.photoFrame?.area, area)
})

test('已有偏移与旋转的贴合层四次旋转、两次反射后保持位置和方向，复制不累计偏移', () => {
  const row = {
    ...image({ x: 0.25, y: 0.125, w: 0.5, h: 0.75 }),
    x: 0.625,
    y: 0.375,
    size: 0.8,
    rotation: 24,
  }
  const copy = duplicateLayer(row)
  assert.equal(copy.x, row.x)
  assert.equal(copy.y, row.y)
  assert.notEqual(copy.id, row.id)
  const photo = picture([row])
  for (let step = 0; step < 4; step++) photo.edit = transform(photo, true)
  assert.deepEqual(photo.edit.layers, [row])
  photo.edit = transform(photo, false)
  assert.equal(photo.edit.layers![0].rotation, -24)
  assert.equal(photo.edit.layers![0].x, 0.375)
  photo.edit = transform(photo, false)
  assert.deepEqual(photo.edit.layers, [row])
  const normal = createLayer('image')
  assert.notEqual(duplicateLayer(normal).x, normal.x)
})

test('拖动按贴合区换算。带透明像素的图层在转向后仍正确点击和绘制', async (t) => {
  let sample = [0, 0]
  const ctx = {
    clearRect() {},
    drawImage(_: unknown, x: number, y: number) {
      sample = [x, y]
    },
    getImageData() {
      const [x, y] = sample
      const alpha = x >= 12 && x < 36 && y >= 6 && y < 18 ? 255 : 0
      return { data: [0, 0, 0, alpha] }
    },
  }
  class Stub {
    naturalWidth = 120
    naturalHeight = 60
    async decode() {}
  }
  for (const [name, value] of [
    ['Image', Stub],
    ['document', { createElement: () => ({ getContext: () => ctx }) }],
  ] as const) {
    const old = Object.getOwnPropertyDescriptor(globalThis, name)
    Object.defineProperty(globalThis, name, { value, configurable: true })
    t.after(() => {
      if (old) Object.defineProperty(globalThis, name, old)
      else Reflect.deleteProperty(globalThis, name)
    })
  }
  const scene = image({ x: 0.1, y: 0.2, w: 0.8, h: 0.6 })
  await prepareLayers([scene])
  const picture1 = picture([scene], { x: 1 / 6, y: 0, w: 2 / 3, h: 1 })
  picture1.edit = transform(picture1, true)
  picture1.edit = transform(picture1, false)
  const { layers, crop } = picture1.edit
  const item = layers![0]
  assert.equal(hitLayer(layers!, 0.32, 0.14, 100, 100, crop), item)
  assert.equal(hitLayer(layers!, 0.68, 0.14, 100, 100, crop), undefined)
  const start = layerPoint(item, { x: 0.32, y: 0.14 }, crop)
  const end = layerPoint(item, { x: 0.44, y: 0.24 }, crop)
  near(end.x - start.x, 0.2)
  near(end.y - start.y, 1 / 12)
  const calls: number[][] = []
  const context = {
    save() {},
    restore() {},
    resetTransform() {},
    translate: (...p: number[]) => calls.push(p),
    rotate: (...p: number[]) => calls.push(p),
    scale: (...p: number[]) => calls.push(p),
    drawImage: (_: unknown, ...p: number[]) => calls.push(p),
  }
  renderLayers(
    { width: 100, height: 100, getContext: () => context } as unknown as HTMLCanvasElement,
    layers,
    crop,
  )
  const expected = [[50, 50], [(3 * Math.PI) / 2], [-1, 1], [-60, -30, 120, 60]]
  assert.equal(calls.length, expected.length)
  expected.forEach((args, n) => args.forEach((v, i) => near(calls[n][i], v)))
})

test('同步排除样片的贴合层，取消保护也保留目标图的贴合层，保留水印手动保护逻辑', () => {
  const sourceScene = image(),
    targetScene = image()
  const material = createLayer('image'),
    text = createLayer('text'),
    logo = createLayer('image')
  const source = { ...blank(), layers: [sourceScene, material, text] }
  const target = { ...blank(), layers: [targetScene, logo] }
  const sync = (from: Edit, to: Edit, protect: boolean) =>
    syncEdit(from, to, [], protect, false, false, false, true)
  assert.deepEqual(sync(source, target, true).layers, [targetScene, logo])
  assert.deepEqual(sync(source, target, false).layers, [targetScene, material, text])
  assert.deepEqual(sync(source, { ...blank(), layers: [targetScene] }, true).layers, [
    targetScene,
    material,
    text,
  ])
  assert.deepEqual(sync({ ...blank(), layers: [sourceScene] }, target, false), target)
  assert.deepEqual(sync(source, blank(), true).layers, [material, text])
  assert.deepEqual(target.layers, [targetScene, logo])
})
