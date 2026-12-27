import test from 'node:test'
import assert from 'node:assert/strict'
import { detectFaces } from '../../desktop/ai/yunet.cjs'

const plane = 640 * 640
type Heads = Record<string, Float32Array>
function heads(): Heads {
  const output: Heads = {}
  for (const stride of [8, 16, 32]) {
    const n = plane / (stride * stride)
    for (const [key, count] of Object.entries({ cls: 1, obj: 1, bbox: 4, kps: 10 }))
      output[key + '_' + stride] = new Float32Array(n * count)
  }
  return output
}

function emit(out: Heads, stride: number, x: number, y: number, w: number, h: number, cls = 1, obj = 1) {
  const col = Math.floor(x / stride),
    row = Math.floor(y / stride)
  const k = col + row * (640 / stride)
  out['cls_' + stride][k] = cls
  out['obj_' + stride][k] = obj
  out['bbox_' + stride].set(
    [x / stride - col, y / stride - row, Math.log(w / stride), Math.log(h / stride)],
    k * 4,
  )
}

function frame(width: number, height: number) {
  return { width, height, rgba: new Uint8ClampedArray(width * height * 4) }
}

function near(actual: number, expected: number) {
  assert.ok(Math.abs(actual - expected) < 1e-6, `${actual} should be close to ${expected}`)
}

test('YuNet 输入为居中黑边 BGR NCHW，透明像素不泄漏颜色，保持输入只读', async () => {
  const image = frame(640, 320)
  image.rgba.set([51, 62, 73, 255, 250, 130, 100, 0, 100, 80, 60, 51])
  const source = image.rgba.slice()
  const run = async (tensor: Float32Array) => {
    assert.ok(tensor instanceof Float32Array)
    assert.equal(tensor.length, plane * 3)
    const offset = 160 * 640
    for (const [k, values] of [
      [0, [73, 0, 12]],
      [1, [62, 0, 16]],
      [2, [51, 0, 20]],
    ] as const) {
      assert.equal(tensor[k * plane + offset - 1], 0)
      assert.deepEqual([...tensor.slice(k * plane + offset, k * plane + offset + 3)], values)
    }
    const out = heads()
    emit(out, 8, 300, 240, 100, 80)
    return out
  }
  const boxes = await detectFaces({ ...image, run })
  assert.equal(boxes.length, 1)
  near(boxes[0].x, 250 / 640)
  near(boxes[0].y, 40 / 320)
  near(boxes[0].w, 100 / 640)
  near(boxes[0].h, 80 / 320)
  assert.deepEqual(image.rgba, source)
})

test('三个步长共用几何均值评分和跨层 NMS，忽略无效值、过小框与低置信框', async () => {
  const out = heads()
  emit(out, 8, 243, 229, 96, 120, 0.85, 0.8)
  emit(out, 32, 240, 230, 94, 120, 0.81, 1)
  emit(out, 16, 550, 220, 50, 90, 1, 0.49)
  emit(out, 8, 300, 30, 40, 60, 1, 0.3)
  emit(out, 8, 100, 320, 5, 6)
  emit(out, 16, 80, 380, Infinity, 54)
  emit(out, 16, 200, 380, 40, 50, NaN)
  emit(out, 32, 240, 480, 40, 50, 1, Infinity)
  const boxes = await detectFaces({ ...frame(640, 640), run: async () => out })
  assert.equal(boxes.length, 2)
  near(boxes[0].score, 0.9)
  near(boxes[0].x, 193 / 640)
  near(boxes[1].score, 0.7)
  near(boxes[1].y, 175 / 640)
})

test('大头照全图未命中时缩小重试，忽略黑边，竖图按取整后的尺寸回贴', async () => {
  const image = frame(229, 481)
  image.rgba.fill(255)
  let calls = 0
  const run = async (input: Float32Array) => {
    const out = heads()
    if (++calls === 1) {
      emit(out, 16, 20, 320, 34, 60)
      assert.equal(input[10 * 640 + 320], 255)
    } else {
      assert.equal(input[10 * 640 + 320], 0)
      const w = Math.round((229 * 320) / 481)
      emit(out, 32, Math.floor((640 - w) / 2) + w / 4, 320, w / 2, 240)
    }
    return out
  }
  const boxes = await detectFaces({ ...image, run })
  assert.equal(calls, 2)
  assert.equal(boxes.length, 1)
  near(boxes[0].x, 0)
  near(boxes[0].w, 0.5)
  near(boxes[0].y, 0.125)
  near(boxes[0].h, 0.75)
})

test('重叠切片串行去重，拒绝内部裁断的框，画面真实边缘保留可见部分', async () => {
  let calls = 0,
    active = false
  const run = async () => {
    assert.equal(active, false)
    active = true
    await Promise.resolve()
    active = false
    const out = heads()
    switch (calls++) {
      case 0: // Global 640 × 320, top = 160.
        emit(out, 16, 230, 260, 40, 50, 0.81)
        break
      case 1: // Tile x = 0, truncated at the right internal seam.
        emit(out, 8, 630, 360, 52, 72)
        emit(out, 8, 460, 201, 80, 100, 0.64)
        break
      case 2: // Tile x = 320
        emit(out, 8, 140, 200, 80, 100)
        emit(out, 8, 341, 209, 20, 22, 0.95)
        break
      case 3: // Tile x = 640
        emit(out, 8, 21, 209, 20, 22, 0.81)
        emit(out, 8, 630, 120, 40, 48, 0.85)
        break
    }
    return out
  }
  const boxes = await detectFaces({ ...frame(1280, 640), run })
  assert.equal(calls, 4)
  assert.equal(boxes.length, 3)
  near(boxes[0].x, 420 / 1280)
  near(boxes[1].x, 651 / 1280)
  near(boxes[2].x, 1250 / 1280)
  near(boxes[2].x + boxes[2].w, 1)
})

test('只选置信度最高的 16 张脸，限制的对象是去重后的结果', async () => {
  const out = heads()
  for (let i = 0; i < 20; i++) {
    const x = (i % 5) * 100 + 60,
      y = Math.floor(i / 5) * 120 + 80
    emit(out, 8, x, y, 52, 64, 0.6 + i * 0.02)
    emit(out, 16, x, y, 52, 64, 0.59 + i * 0.02)
  }
  const boxes = await detectFaces({ ...frame(640, 640), run: async () => out })
  assert.equal(boxes.length, 16)
  near(boxes[0].score, Math.sqrt(0.98))
  near(boxes.at(-1).score, Math.sqrt(0.68))
})

test('校验图像范围和输出头，窄条、小图与空结果安全退出，推理异常交给调用方回退', async () => {
  let calls = 0
  const run = async () => {
    calls++
    return heads()
  }
  assert.deepEqual(await detectFaces({ ...frame(1600, 1), run }), [])
  await assert.rejects(detectFaces({ ...frame(1601, 2), run }), /RGBA/)
  await assert.rejects(detectFaces({ ...frame(24, 10), width: 22, run }), /RGBA/)
  assert.equal(calls, 0)
  assert.deepEqual(await detectFaces({ ...frame(12, 1600), run }), [])
  assert.equal(calls, 4)
  await assert.rejects(detectFaces({ ...frame(90, 100), run: async () => ({}) }), /尺寸/)
  await assert.rejects(
    detectFaces({
      ...frame(64, 64),
      run: async () => {
        throw Error('设备繁忙')
      },
    }),
    /设备繁忙/,
  )
})
