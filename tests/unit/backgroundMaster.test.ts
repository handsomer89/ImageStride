import assert from 'node:assert/strict'
import test from 'node:test'
import { PNG } from 'pngjs'
import { applyBackdrop, backgroundDefaults } from '../../src/engine/masks/backdrop.ts'
import { backdropConfig, transformBackdrop, type PhotoBackdrop } from '../../src/engine/masks/background.ts'
import { backgroundSize } from '../../src/engine/masks/backgroundFile.ts'
import { imageDefaults, imageReader, packImage } from '../../src/engine/masks/backgroundImage.ts'
import {
  activeBackground,
  backgroundDimensions,
  loadBackgroundMaster,
  withBackgroundMaster,
} from '../../src/engine/masks/backgroundMaster.ts'
import { pack } from '../../src/engine/masks/raster.ts'

class Pixels {
  width: number
  height: number
  data: Uint8ClampedArray
  constructor(width: number, height: number) {
    this.width = width
    this.height = height
    this.data = new Uint8ClampedArray(width * height * 4)
    this.data.fill(255)
  }
}

// Node has no browser canvas. Decode the actual PNG and emulate only the
// worker's unscaled strip readback. All sampling and composition are real.
let reads = 0,
  closed = 0
class Band {
  top = 0
  source!: Buffer
  globalCompositeOperation = 'source-over'
  getContext() {
    return this
  }
  drawImage(
    png: PNG,
    x: number,
    top: number,
    width: number,
    height: number,
    dx: number,
    dy: number,
    dw: number,
    dh: number,
  ) {
    assert.equal(this.globalCompositeOperation, 'copy')
    assert.deepEqual([x, dx, dy, width, height], [0, 0, 0, dw, dh])
    assert.equal(width, png.width)
    assert.ok(width * height <= 1048576)
    this.top = top
    this.source = png.data
  }
  getImageData(_x: number, _y: number, width: number, height: number) {
    reads++
    const start = this.top * width * 4
    return { data: new Uint8ClampedArray(this.source.subarray(start, start + width * height * 4)) }
  }
}
Object.assign(globalThis, {
  ImageData: Pixels,
  OffscreenCanvas: Band,
  createImageBitmap: async (blob: Blob) => ({
    ...PNG.sync.read(Buffer.from(await blob.arrayBuffer())),
    close: () => closed++,
  }),
})

function fixture(width = 1607, height = 13) {
  const full = new ImageData(width, height)
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4
      full.data[i] = (x & 1) * 255
      full.data[i + 1] = (y * 13) % 256
      full.data[i + 2] = (x * 31 + y * 7) % 256
    }
  const bytes = PNG.sync.write({ width, height, data: Buffer.from(full.data) })
  const master = { id: 'f'.repeat(64), width, height }
  const { w, h } = backgroundSize(width, height)
  // Deliberately distinct proxy detects stale downsample caches on either side.
  const image = { ...packImage(new ImageData(w, h)), master }
  const bg: PhotoBackdrop = {
    ...backgroundDefaults,
    ...imageDefaults,
    quality: 'matte',
    mode: 'image',
    clean: 0,
    image,
    matte: pack(1, 1, 1, Uint8Array.of(0)),
  }
  return { bg, bytes, full, image }
}

function turn(src: ImageData, rotate: boolean) {
  const { width: w, height: h } = src
  const out = new ImageData(rotate ? h : w, rotate ? w : h)
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = 4 * (y * w + x)
      const j = 4 * (rotate ? x * h + h - 1 - y : y * w + w - 1 - x)
      out.data.set(src.data.subarray(i, i + 4), j)
    }
  return out
}

test('原尺寸合成跨多条带保留逐像素纹理，预览和二次补边采样各取正确来源', async () => {
  const { bg, bytes, full, image } = fixture(2051, 516)
  const padded = Buffer.concat([Buffer.alloc(7), bytes, Buffer.alloc(4)])
  const png = await loadBackgroundMaster(bg, async (id) => {
    assert.equal(id, image.master.id)
    return padded.subarray(7, 7 + bytes.length)
  })
  assert.equal(png?.type, 'image/png')
  assert.equal(png?.size, bytes.length)
  const canvas = new ImageData(full.width, full.height)
  const small = new ImageData(61, 13)
  const preview = applyBackdrop(small, bg)
  assert.deepEqual(preview.data, small.data)
  const initialReads = reads,
    initialClosed = closed
  const result = await withBackgroundMaster(bg, structuredClone(png), () => {
    assert.ok(activeBackground(image))
    assert.notDeepEqual(applyBackdrop(small, bg).data, preview.data)
    const read = imageReader(image, bg, full.width, full.height, [0, 0, 0])
    const pixel = new Float64Array(3)
    read(2036, 514, pixel)
    const at = 4 * (514 * full.width + 2036)
    assert.deepEqual([...pixel], [...full.data.subarray(at, at + 3)])
    return applyBackdrop(canvas, bg)
  })
  assert.equal(reads - initialReads, 2)
  assert.equal(closed - initialClosed, 1)
  assert.deepEqual(result.data, full.data)
  assert.equal(activeBackground(image), undefined)
  assert.deepEqual(applyBackdrop(small, bg).data, preview.data)
})

test('原尺寸透明边缘与预览使用同一套预乘算法，隐藏红色不混入衬底', async () => {
  const { bg, full } = fixture(1607, 3)
  const { width, height, data } = full
  data.set([255, 0, 0, 0, 0, 255, 0, 128])
  const png = await loadBackgroundMaster(bg, async () =>
    PNG.sync.write({ width, height, data: Buffer.from(data) }),
  )
  const placed: PhotoBackdrop = { ...bg, imageFit: 'stretch', imageScale: 200, imageY: -10, color: '#102030' }
  const result = await withBackgroundMaster(placed, png, () =>
    applyBackdrop(new ImageData(width, height), placed),
  )
  assert.deepEqual([...result.data.subarray(0, 8)], [16, 32, 48, 255, 8, 144, 24, 255])
})

test('同步后仍读母版，连续旋转、镜像与自定义位移和缩放保持一致', async () => {
  const { bg, bytes, image } = fixture(1607, 85)
  const params = { ...bg, imageScale: 83, imageX: -7, imageY: 11 }
  const config = backdropConfig(params)
  assert.doesNotMatch(JSON.stringify(config), /payload|master/)
  const synced: PhotoBackdrop = JSON.parse(JSON.stringify({ ...config, image, matte: bg.matte }))
  const png = await loadBackgroundMaster(synced, async () => bytes)
  const original = new ImageData(119, 32)
  const composed = await withBackgroundMaster(synced, png, () => applyBackdrop(original, synced))
  let photo = original,
    expected = composed,
    current = synced
  // R,R,R,R restores identity; F,R,R,R,R,F traverses the mirrored states.
  for (const rotate of [true, true, true, true, false, true, true, true, true, false]) {
    current = transformBackdrop(current, rotate)
    assert.deepEqual(current.image!.master, image.master)
    photo = turn(photo, rotate)
    expected = turn(expected, rotate)
    const size = backgroundDimensions(current.image!)
    assert.deepEqual(size, photo.width > photo.height ? { w: 1607, h: 85 } : { w: 85, h: 1607 })
    const actual = await withBackgroundMaster(current, png, () => applyBackdrop(photo, current))
    assert.ok(actual.data.every((v, i) => Math.abs(v - expected.data[i]) <= 1))
  }
  assert.deepEqual(current, synced)
  const mixed = transformBackdrop(transformBackdrop(synced, true), false)
  const flipped = await withBackgroundMaster(mixed, png, () =>
    applyBackdrop(turn(turn(original, true), false), mixed),
  )
  const reference = turn(turn(composed, true), false)
  assert.ok(flipped.data.every((v, i) => Math.abs(v - reference.data[i]) <= 1))
})

test('母版缺失、尺寸错误和渲染异常均不静默降级，结束后清理临时像素', async () => {
  const { bg, bytes, image } = fixture()
  await assert.rejects(loadBackgroundMaster(bg), /原尺寸背景/)
  await assert.rejects(
    loadBackgroundMaster(bg, async () => bytes.subarray(0, 20)),
    /原尺寸背景/,
  )
  const png = await loadBackgroundMaster(bg, async () => bytes)
  const wrong = { ...bg, image: { ...image, master: { ...image.master, width: 5 } } }
  await assert.rejects(
    loadBackgroundMaster(wrong, async () => bytes),
    /原尺寸背景/,
  )
  await assert.rejects(
    withBackgroundMaster(wrong, png, () => false),
    /原尺寸背景/,
  )
  await assert.rejects(
    withBackgroundMaster(bg, undefined, () => false),
    /原尺寸背景/,
  )
  await assert.rejects(
    withBackgroundMaster(bg, png, () => {
      throw Error('后续渲染失败')
    }),
    /后续渲染失败/,
  )
  assert.equal(activeBackground(image), undefined)
})

test('旧工程与停用的背景不读母版，预览分辨率与原有处理保持兼容', async () => {
  const { bg, image } = fixture()
  const legacy = { ...bg, image: packImage(new ImageData(1600, 13)) }
  let loaded = false
  for (const edit of [undefined, legacy, { ...bg, mode: 'solid' as const }]) {
    const blob = await loadBackgroundMaster(edit, async () => {
      loaded = true
      return new Uint8Array()
    })
    assert.equal(blob, undefined)
    assert.equal(await withBackgroundMaster(edit, blob, () => 42), 42)
  }
  assert.equal(loaded, false)
  assert.equal(activeBackground(image), undefined)
  assert.deepEqual(backgroundDimensions(legacy.image), { w: 1600, h: 13 })
})
