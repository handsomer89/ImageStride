import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import { comparisonBox, frameFor, prepareInput } from '../../src/features/models/compare.ts'
import { skinSubject } from '../../src/features/models/skinRecipe.ts'
import {
  drawPortraitCrop,
  inheritPortraitSource,
  portraitCrop,
  portraitSize,
  registerPortraitCanvas,
  registerPortraitSource,
  releasePortraitSource,
  sensorCrop,
} from '../../src/engine/portrait/source.ts'

// No canvas backing stores, model weights, or camera files are required.
type Box = { x: number; y: number; w: number; h: number }
function canvas(width: number, height: number) {
  const draws: unknown[][] = []
  const transforms: number[][] = []
  const ctx = {
    fillRect() {},
    drawImage: (...args: unknown[]) => draws.push(args),
    getImageData: (_x: number, _y: number, w: number, h: number) => ({ width: w, height: h }),
    translate: (...args: number[]) => transforms.push(args),
    scale: (...args: number[]) => transforms.push(args),
    rotate: (...args: number[]) => transforms.push(args),
  }
  return { width, height, draws, transforms, getContext() { return { ...ctx, canvas: this } } } as unknown as HTMLCanvasElement & {
    draws: unknown[][]
    transforms: number[][]
  }
}
function fit(width: number, height: number, edge = 2048) {
  const k = edge / Math.max(width, height)
  return canvas(Math.round(width * k), Math.round(height * k))
}
const master = canvas(8256, 5504)
const camera = () => fit(master.width, master.height)
const face = (size: number, x = 0.58, y = 0.36, width = master.width, height = master.height) => {
  const points = Array.from({ length: 478 }, () => ({ x, y }))
  points[234].x -= size / 2 / width
  points[454].x += size / 2 / width
  points[10].y -= size / 2 / height
  points[152].y += size / 2 / height
  return points
}

const reads: { file: Blob; rect: Box; closed: boolean; options?: ImageBitmapOptions }[] = []
const tiles: ReturnType<typeof canvas>[] = []
Object.assign(globalThis, {
  document: {
    createElement: () => {
      const tile = canvas(1, 1)
      tiles.push(tile)
      return tile
    },
  },
  createImageBitmap: async (
    file: Blob,
    x: number,
    y: number,
    w: number,
    h: number,
    options?: ImageBitmapOptions,
  ) => {
    const request = { file, rect: { x, y, w, h }, closed: false, options }
    reads.push(request)
    return {
      width: w,
      height: h,
      close: () => {
        request.closed = true
      },
    }
  },
})
afterEach(() => {
  releasePortraitSource()
  reads.length = tiles.length = 0
})

test('算法对比的整图副本继承原片取样，小范围降噪与放大试算不继承', () => {
  const original = camera()
  registerPortraitCanvas(original, master)
  const points = { faces: [face(120)], bodies: [] }
  for (const feature of ['repair', 'tone', 'noise', 'upscale'] as const) {
    const frame = frameFor(original, feature, comparisonBox(original, feature))
    const { image, pixels } = prepareInput(original, frame)
    if (feature === 'repair' || feature === 'tone') {
      assert.throws(() => skinSubject(points, pixels, feature), /人脸太小/)
      assert.equal(skinSubject(points, portraitSize(image), feature).index, 0)
    } else assert.equal(portraitSize(image), image)
  }
})

test('原片的 96 像素门槛在 2048 与 3072 预览上相同，允许贴边，不接受缺点和无效坐标', () => {
  const original = canvas(8192, 4096)
  const tiny = face(63, 0.5, 0.5, 8192, 4096),
    valid = face(64, 0.5, 0.5, 8192, 4096)
  for (const edge of [2048, 3072]) {
    const preview = fit(8192, 4096, edge)
    assert.equal(portraitCrop(valid, preview), undefined)
    registerPortraitCanvas(preview, original)
    assert.equal(portraitCrop(tiny, portraitSize(preview)), undefined)
    assert.deepEqual(portraitCrop(valid, portraitSize(preview)), { x: 4048, y: 2000, w: 96, h: 96 })
  }
  assert.deepEqual(portraitCrop(face(128, 0, 1, 8192, 4096), original), { x: 0, y: 4000, w: 96, h: 96 })
  assert.equal(portraitCrop(valid.slice(0, 467), original), undefined)
  valid[90].x = NaN
  assert.equal(portraitCrop(valid, original), undefined)
  assert.equal(portraitCrop(face(120, 2), master), undefined)
})

// Project the four actual pixels at the corners, independently of the
// half-open box arithmetic in sensorCrop. Includes odd edges and reflections.
function forward(box: Box, width: number, height: number, turn: number, flip: boolean) {
  const points = []
  for (let x of [box.x, box.x + box.w - 1])
    for (const y of [box.y, box.y + box.h - 1]) {
      let u = x,
        v = y,
        w = width,
        h = height
      for (let n = 0; n < turn; n++) {
        const oldX = u
        u = h - 1 - v
        v = oldX
        const oldW = w
        w = h
        h = oldW
      }
      points.push({ x: flip ? w - 1 - u : u, y: v })
    }
  const xs = points.map((p) => p.x),
    ys = points.map((p) => p.y)
  const x = Math.min(...xs),
    y = Math.min(...ys)
  return { x, y, w: Math.max(...xs) - x + 1, h: Math.max(...ys) - y + 1 }
}

test('原片裁区逆投影与原图旋转、水平镜像顺序一致，奇数画幅四角无单像素偏移', async () => {
  const width = 8257,
    height = 5503
  const file = new Blob(['exif-oriented'])
  const raw = { x: width - 134, y: 64, w: 134, h: 97 }
  for (const turn of [0, 1, 2, 3])
    for (const flip of [false, true]) {
      const box = forward(raw, width, height, turn, flip)
      assert.deepEqual(sensorCrop(box, width, height, turn, flip), raw)
      const preview = turn % 2 ? fit(height, width) : fit(width, height)
      registerPortraitSource(preview, width, height, turn - 4, flip, async () => file)
      const destination = canvas(box.w, box.h)
      await drawPortraitCrop(preview, box, destination)
      assert.deepEqual(reads.at(-1)?.rect, raw)
      assert.equal(reads.at(-1)?.closed, true)
      const tile = tiles.at(-1)!
      assert.deepEqual(tile.transforms, [[box.w / 2, box.h / 2], [flip ? -1 : 1, 1], [(turn * Math.PI) / 2]])
      assert.deepEqual(tile.draws[0].slice(1), [-raw.w / 2, -raw.h / 2, raw.w, raw.h])
      assert.equal(destination.draws[0][0], tile)
    }
})

test('同一预览的并发与连续祛瑕、匀肤用同一份裁片，备用原片只读一次且切换解码即释放', async () => {
  const preview = camera()
  const box = portraitCrop(face(120), master)!
  const other = portraitCrop(face(90, 0.83), master)!
  const file = new Blob(['fbdd=1&recover=1'])
  let count = 0
  registerPortraitSource(preview, master.width, master.height, 0, false, async () => {
    count++
    return file
  })
  const review = fit(master.width, master.height, 1536)
  inheritPortraitSource(review, preview)
  await Promise.all([
    drawPortraitCrop(preview, box, canvas(box.w, box.h)),
    drawPortraitCrop(review, box, canvas(512, 512)),
    drawPortraitCrop(preview, other, canvas(512, 512)),
  ])
  assert.equal(count, 1)
  assert.equal(reads.length, 2)
  assert.ok(reads.every((entry) => entry.file === file && entry.closed))
  assert.deepEqual(
    reads.map((entry) => entry.rect),
    [box, other],
  )
  const fresh = camera(),
    backup = new Blob(['fbdd=0'])
  registerPortraitSource(
    fresh,
    master.width,
    master.height,
    0,
    false,
    async () => assert.fail('原片仍在，不能再读盘'),
    backup,
  )
  await drawPortraitCrop(fresh, box, canvas(512, 512))
  assert.equal(reads.at(-1)?.file, backup)
  assert.equal(tiles[0].width, 1)
  assert.equal(tiles[1].height, 1)
  assert.ok(tiles[2].width > 1)
})

test('导出原图直接取样，小图、未登记示例、无需放大的近景预览不额外读取', async () => {
  const box = portraitCrop(face(100), master)!
  const preview = camera()
  const output = canvas(box.w, box.h)
  registerPortraitCanvas(preview, master)
  await drawPortraitCrop(preview, box, output)
  assert.deepEqual(output.draws[0], [master, box.x, box.y, box.w, box.h, 0, 0, box.w, box.h])
  const sample = canvas(1536, 1024)
  registerPortraitCanvas(sample, canvas(2600, 1734))
  assert.equal(portraitSize(sample), sample)
  const unregistered = camera()
  assert.equal(portraitSize(unregistered), unregistered)
  const large = camera()
  registerPortraitSource(large, master.width, master.height, 0, false, async () =>
    assert.fail('无需读取近景'),
  )
  const tone = canvas(512, 512)
  await drawPortraitCrop(large, { x: 120, y: 140, w: 3600, h: 3600 }, tone)
  assert.equal(tone.draws[0][0], large)
  assert.equal(reads.length, 0)
})

test('来源读取失败可以重试，裁片占用超过 8 MiB 时不再保留额外像素', async () => {
  const preview = camera()
  let attempts = 0
  registerPortraitSource(preview, master.width, master.height, 0, false, async () => {
    if (++attempts === 1) throw Error('试读失败')
    return new Blob(['retry'])
  })
  const box = { x: 32, y: 101, w: 1200, h: 1200 }
  const read = (x: number) => drawPortraitCrop(preview, { ...box, x }, canvas(1200, 1200))
  await assert.rejects(read(0), /试读失败/)
  await read(0)
  await read(1000)
  await read(0)
  assert.equal(attempts, 2)
  assert.equal(tiles.length, 1)
  assert.equal(reads.length, 2)
  assert.ok(reads.every((entry) => entry.closed))
})

test('大面积竖拍人脸按网络上限交换缩放轴，裁剪读回后立即释放', async () => {
  const preview = fit(master.height, master.width)
  registerPortraitSource(preview, master.width, master.height, 1, false, async () => new Blob(['rotated']))
  await drawPortraitCrop(preview, { x: 570, y: 280, w: 2000, h: 1600 }, canvas(1280, 1024))
  assert.deepEqual(reads[0].options, { resizeWidth: 1024, resizeHeight: 1280, resizeQuality: 'high' })
  assert.equal(reads[0].closed, true)
  assert.equal(tiles.length, 0)
})
