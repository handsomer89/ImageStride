import assert from 'node:assert/strict'
import test from 'node:test'
import { blank, transform, type Photo } from '../../src/core/model.ts'
import { photoFrame, transformImageLayer, transformRectangle } from '../../src/engine/layerGeometry.ts'
import { createLayer, prepareLayers, type Layer } from '../../src/engine/layers.ts'
import { checkScene, sceneLayers, scenePhoto, sceneInput } from '../../src/engine/generation/photoLayers.ts'
import { projectGarment } from '../../src/engine/generation/garment.ts'
import { clipPatch } from '../../src/engine/generation/patch.ts'
import { entire } from '../../src/engine/generation/geometry.ts'
import { manualGarment } from '../../src/engine/garment/settings.ts'
import { pack } from '../../src/engine/masks/raster.ts'

const box = { x: 0.1, y: 0.2, w: 0.8, h: 0.6 }
function layer(name: string): Layer {
  return {
    ...createLayer('image'),
    name,
    size: 1,
    src: 'data:image/png;base64,' + btoa(name),
    photoFrame: photoFrame(box),
  }
}

test('连续生成的预览、取景与原尺寸合成仅带可见贴合层，保留顺序与透明度', () => {
  const upper = layer('second')
  upper.opacity = 0.45
  upper.blend = 'multiply'
  const lower = layer('first')
  const other = createLayer('image')
  const layers = [
    lower,
    other,
    { ...layer('off'), visible: false },
    createLayer('text'),
    upper,
    { ...layer('zero'), opacity: 0 },
  ]
  const selected = sceneLayers(layers)
  assert.deepEqual(selected, [lower, upper])
  assert.equal(selected[1], upper)
  checkScene(selected)
  assert.throws(() => checkScene([{ ...upper, photoFrame: photoFrame({ ...box, w: 0 }) }]), /位置无效/)
  assert.throws(() => checkScene([{ ...upper, photoFrame: { ...photoFrame(box), turns: NaN } }]), /位置无效/)
  const photo = { edit: { ...blank(), layers, crop: box } } as Photo
  const filtered = scenePhoto(photo)
  assert.deepEqual(filtered.edit.layers, selected)
  assert.equal(filtered.edit.crop, box)
  assert.equal(photo.edit.layers, layers)
  assert.equal(photo.edit.layers?.length, 6)
  assert.deepEqual(sceneLayers(), [])
  const original = {} as HTMLCanvasElement,
    cropped = {} as HTMLCanvasElement
  const simple = sceneInput(original, cropped, box, [])
  assert.equal(simple.view, cropped)
  assert.equal(simple.local.image, original)
  assert.equal(simple.local.crop, box)
})

// A recording 2D context checks draw order and coordinates without a display,
// browser, image file, diffusion runtime or graphics device.
test('不改缓存底图，局部输入只裁剪一次，重放旋转镜像后仍用编辑器的贴合几何', async () => {
  class Decoded {
    naturalWidth = 120
    naturalHeight = 60
    src = ''
    async decode() {}
  }
  class Surface {
    width = 150
    height = 100
    calls: unknown[][] = []
    x = 0
    y = 0
    mirrored = false
    angle = 0
    globalAlpha = 1
    globalCompositeOperation = 'source-over'
    getContext() {
      return this
    }
    save() {}
    restore() {}
    resetTransform() {
      this.mirrored = false
      this.angle = 0
    }
    translate(x: number, y: number) {
      this.x = x
      this.y = y
    }
    rotate(deg: number) {
      this.angle = deg
    }
    scale(s: number) {
      this.mirrored = s < 0
    }
    drawImage(input: Decoded | Surface, ...dimensions: number[]) {
      if (input instanceof Surface) {
        this.calls.push(['copy', input, ...dimensions])
        return
      }
      this.calls.push([
        input.src,
        this.globalAlpha,
        this.globalCompositeOperation,
        this.x,
        this.y,
        this.angle,
        this.mirrored,
        ...dimensions,
      ])
    }
  }
  const host = globalThis as Record<string, unknown>
  const oldImage = host.Image,
    oldDoc = host.document
  host.Image = Decoded
  host.document = {
    createElement: (tag: string) => {
      assert.equal(tag, 'canvas')
      return new Surface()
    },
  }
  try {
    const original = new Surface()
    const canvas = original as unknown as HTMLCanvasElement
    const lower = layer('layer-a')
    const top = { ...layer('layer-b'), opacity: 0.5, blend: 'screen' as const }
    await prepareLayers([lower, top])
    const full = sceneInput(canvas, canvas, null, [lower, top])
    assert.notEqual(full.view, canvas)
    assert.equal(full.view, full.local.image)
    assert.equal(full.local.crop, null)
    assert.deepEqual(original.calls, [])
    const first = (full.view as unknown as Surface).calls
    assert.deepEqual(first[0], ['copy', original, 0, 0])
    assert.deepEqual(first[1], [lower.src, 1, 'source-over', 75, 50, 0, false, -60, -30, 120, 60])
    assert.deepEqual(first[2], [top.src, 0.5, 'screen', 75, 50, 0, false, -60, -30, 120, 60])
    const upright = transformImageLayer(transformImageLayer(top, true), false)
    const crop = transformRectangle(transformRectangle(box, true), false)
    const cropped = new Surface()
    cropped.width = 60
    cropped.height = 120
    const view = sceneInput(canvas, cropped as unknown as HTMLCanvasElement, crop, [upright])
    assert.equal(view.view, cropped)
    assert.equal(view.local.image, cropped)
    assert.equal(view.local.crop, null)
    assert.equal(cropped.calls.length, 1)
    const row = cropped.calls[0]
    assert.equal(row[0], top.src)
    assert.ok(Math.abs(Number(row[3]) - 30) < 1e-8)
    assert.ok(Math.abs(Number(row[4]) - 60) < 1e-8)
    assert.deepEqual(row.slice(5), [Math.PI * 1.5, true, -60, -30, 120, 60])
    assert.deepEqual(original.calls, [])
    await assert.rejects(prepareLayers(sceneLayers([{ ...lower, src: undefined }])), /无法读取图片图层/)
  } finally {
    if (oldImage === undefined) delete host.Image
    else host.Image = oldImage
    if (oldDoc === undefined) delete host.document
    else host.document = oldDoc
  }
})

const width = 12,
  height = 8
function handPainted() {
  const garment = manualGarment(width, height)
  const ink = new Uint8Array(width * height)
  for (let y = 2; y < 6; y++) for (let x = 3; x < 9; x++) ink[y * width + x] = 255
  ink[3 * width + 4] = 0
  return {
    ...blank(),
    garment: { ...garment, custom: pack(width, height, 1, ink) },
    crop: { x: 3 / width, y: 2 / height, w: 6 / width, h: 4 / height },
  }
}
test('未装智能选区时沿用手绘衣物，裁剪、旋转、镜像后保留手持物孔洞', () => {
  const edit = handPainted()
  assert.equal(projectGarment(blank(), { width, height }), undefined)
  const m = projectGarment(edit, { width: 6, height: 4 })!
  assert.equal(m.blocked, false)
  assert.match(m.hint, /手绘衣物/)
  assert.equal(m.mask.alpha.filter(Boolean).length, 23)
  assert.equal(m.mask.alpha[7], 0)
  const half = projectGarment(edit, { width: 3, height: 2 })!
  assert.deepEqual([...half.mask.alpha], [0, 255, 255, 255, 255, 255])
  const photo = { edit, width, height } as Photo
  const clockwise = transform(photo, true)
  const rot = projectGarment(clockwise, { width: 4, height: 6 })!
  assert.equal(rot.mask.alpha.filter(Boolean).length, 23)
  assert.equal(rot.mask.alpha[1 * 4 + 2], 0)
  const flip = transform({ ...photo, edit: clockwise }, false)
  const reflected = projectGarment(flip, { width: 4, height: 6 })!
  assert.equal(reflected.mask.alpha.filter(Boolean).length, 23)
  assert.equal(reflected.mask.alpha[1 * 4 + 1], 0)
})

test('已识别衣物仅重放本图保护范围，已知皮肤与减选处都不能被生成覆盖', () => {
  const edit = handPainted()
  const data = new Uint8Array(width * height * 2)
  data.fill(4 * 6, 0, width * height)
  data.fill(255, width * height)
  data[3 * width + 5] = 3 * 6
  const garment = { map: pack(width, height, 2, data), custom: edit.garment.custom }
  const original = structuredClone(garment)
  const selected = projectGarment({ ...edit, garment }, { width: 6, height: 4 })!
  assert.match(selected.hint, /保护范围/)
  assert.deepEqual([...selected.mask.alpha.slice(6, 10)], [255, 0, 0, 255])
  assert.deepEqual(garment, original)
})

test('浅色衣物沿用同一筛选规则，避开深色、彩色、透明区域', () => {
  const edit = handPainted()
  edit.garment.range = 'light'
  const data = new Uint8ClampedArray(6 * 4 * 4).fill(255)
  data.set([30, 30, 30, 255, 255, 60, 60, 255, 255, 255, 255, 0])
  const selected = projectGarment(
    edit,
    { width: 6, height: 4 },
    () => ({ width: 6, height: 4, data }) as ImageData,
  )!
  assert.deepEqual([...selected.mask.alpha.slice(0, 5)], [0, 0, 0, 255, 255])
  assert.match(selected.hint, /浅色/)
  assert.equal(selected.mask.alpha[7], 0)
})

test('衣物 RGBA 放大到原尺寸后逐像素保留擦除孔洞，半透明缝线只限制一次', () => {
  const mask = { width: 4, height: 1, alpha: Uint8Array.from([127, 127, 0, 255]) }
  const data = new Uint8ClampedArray(16 * 4).fill(255)
  for (let i = 0; i < 8; i++) data[i * 4 + 3] = 127
  clipPatch({ width: 16, height: 1, data } as ImageData, entire, mask, mask.alpha, true)
  assert.equal(data[3], 127)
  for (let i = 8; i < 12; i++) assert.deepEqual([...data.slice(i * 4, i * 4 + 4)], [0, 0, 0, 0])
  assert.equal(data.at(-1), 255)
})

test('空选区、形变、损坏蒙版和无效构图保持空白，不自动重新识别或退回全图', () => {
  const edit = handPainted()
  const face = {
    landmarks: { faces: [[]], bodies: [] },
    values: { acne: 40 },
    people: {},
    bodies: {},
    manual: [],
  }
  assert.equal(projectGarment({ ...edit, portrait: face }, { width, height })?.blocked, false)
  for (const bad of [
    { ...edit, warps: [{ dx: 0.5 }] as never },
    { ...edit, portrait: { ...face, values: { slimFace: 20 } } },
    { ...edit, portrait: { ...face, people: { 0: { eyeSize: 19 } } } },
    { ...edit, portrait: { ...face, landmarks: { faces: [], bodies: [[]] }, bodies: { 0: { waist: 40 } } } },
    { ...edit, crop: { ...edit.crop, w: 1.5 } },
    { ...edit, crop: { ...edit.crop, h: NaN } },
    { ...edit, crop: { x: 0, y: 0, w: 0.1, h: 0.1 } },
    { ...edit, garment: { ...edit.garment, custom: pack(2, 2, 1, new Uint8Array(4)) } },
    { ...edit, garment: manualGarment(width, height) },
  ]) {
    const blocked = projectGarment(bad, { width, height })!
    assert.ok(blocked.blocked)
    assert.equal(blocked.mask.alpha.some(Boolean), false)
    assert.match(blocked.hint, /手动/)
  }
})
