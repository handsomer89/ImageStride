import assert from 'node:assert/strict'
import test from 'node:test'
import { validateRequest } from '../../desktop/generation/request.cjs'
import { diffusionSize, entire, focusBox, maskBounds } from '../../src/engine/generation/geometry.ts'
import { readWorkflow, saveWorkflow, templateFor } from '../../src/engine/generation/workflow.ts'
import { initialDraft, updateDraft } from '../../src/features/generation/draft.ts'
import { supportsDetail } from '../../src/engine/masks/detail.ts'
import {
  area,
  createSampleCache,
  detailStrength,
  detailTiles,
  generatedTarget,
  generationBox,
  protectAlpha,
  recommendedSize,
  samplingSource,
  transparentCorner,
  upscalePlan,
} from '../../src/engine/generation/quality.ts'
import { upscale } from '../../desktop/ai/detail/index.cjs'

const fast = { ramGiB: 32, availableGiB: 14, vramGiB: 16 }
const small = { ramGiB: 16, availableGiB: 6, vramGiB: 8 }
const full = { width: 6040, height: 4032 }
const preview = { width: 3072, height: 2051 }
const size = (width: number, height: number) => ({ width, height })

test('同一原片取景允许换种子或修蒙版时复用首帧，底图、编辑、画幅或位置变化则失效', () => {
  const cache = createSampleCache()
  const box = { x: 0.25, y: 0.25, w: 0.4, h: 0.4 }
  const key = { source: {}, photo: 'one', edit: {}, box }
  const dims = size(128, 128)
  const frame = { ...dims, rgba: new Uint8Array(area(dims) * 4) }
  cache.put(key, frame)
  assert.equal(cache.get({ ...key, box: { ...box } }, dims), frame)
  for (const changed of [{ source: {} }, { photo: 'two' }, { edit: {} }, { box: { ...box, y: 0.24 } }])
    assert.equal(cache.get({ ...key, ...changed }, dims), undefined)
  assert.equal(cache.get(key, size(128, 256)), undefined)
  const another = { ...key, source: {} }
  cache.put(another, frame)
  assert.equal(cache.get(key, dims), undefined)
  assert.equal(cache.get(another, dims), frame)
  cache.clear()
  assert.equal(cache.get(another, dims), undefined)
  assert.throws(() => cache.put(key, { ...frame, width: 5000, height: 5000 }), /缓存上限/)
  assert.throws(() => cache.put(key, { ...frame, rgba: new Uint8Array(8) }), /缓存上限/)
})

test('自动画质只在大画幅、高配和足够余量时上调，手动 1536 可跨低显存设备导入', () => {
  assert.equal(recommendedSize(1024, fast, false, full), 1280)
  assert.equal(recommendedSize(1024, fast, false, size(439, 291)), 1024)
  assert.equal(recommendedSize(1024, { ...fast, availableGiB: 3 }, false, full), 1024)
  assert.equal(recommendedSize(1024, { ...fast, vramGiB: 12 }, false, full), 1024)
  assert.equal(recommendedSize(1024, fast, true, full), 768)
  assert.equal(recommendedSize(768, fast, false, full), 768)
  assert.equal(recommendedSize(512, small, true, full), 512)
  for (const resolution of [512, 768, 1024, 1280, 1536] as const) {
    const recipe = { ...templateFor('fill'), resolution }
    const saved = readWorkflow(saveWorkflow(recipe))
    const restored = updateDraft(initialDraft({ mode: 'edit', compact: true }), {
      type: 'restore',
      workflow: saved,
    })
    const ready = updateDraft(restored, {
      type: 'ready',
      state: { variant: 'turbo4', plan: { compact: true, resolution: 512 } },
    })
    assert.deepEqual(ready.workflow, recipe)
  }
})

test('1536 试验档按 32 对齐且不突破单帧 240 万像素、长边 2048，旧档仍在原预算内', () => {
  const message = {
    id: 'hd-pixel-limits',
    variant: 'turbo',
    provider: 'qwen-image-2.1',
    prompt: '恢复墙面',
    negative: '',
    compact: false,
    seed: 42,
    steps: 8,
    cfg: 1,
    frames: [],
  }
  for (const resolution of [1280, 1536]) {
    for (let i = 1; i <= 12000; i++) {
      const dims = diffusionSize(i / 1000, resolution)
      assert.equal((dims.width % 32) + (dims.height % 32), 0)
      assert.ok(area(dims) <= (resolution === 1280 ? 1700000 : 2400000))
      assert.ok(Math.max(dims.width, dims.height) <= 2048)
      if (i % 125 === 0) assert.doesNotThrow(() => validateRequest({ ...message, ...dims }))
    }
  }
  assert.deepEqual(diffusionSize(1, 1536), size(1536, 1536))
  assert.throws(() => diffusionSize(1, 1537))
  assert.throws(() => validateRequest({ ...message, width: 2048, height: 1184 }))
  assert.throws(() => validateRequest({ ...message, ...full }))
  const native = diffusionSize(1.5, 1536)
  const frame = { ...native, rgba: new Uint8Array(area(native) * 4) }
  assert.doesNotThrow(() => validateRequest({ ...message, ...native, frames: [frame, frame] }))
})

function rectangle(left: number, top: number, width: number, height: number) {
  const m = { width: 1536, height: 1024, alpha: new Uint8Array(1536 * 1024) }
  for (let y = top; y < top + height; y++) m.alpha.fill(255, y * 1536 + left, y * 1536 + left + width)
  return m
}

test('大图针对取景内的有效细节分配像素，任何位置都不截断所选区域', () => {
  for (const mask of [
    rectangle(0, 0, 740, 80),
    rectangle(1430, 230, 106, 794),
    rectangle(510, 345, 390, 350),
    rectangle(0, 0, 1536, 1024),
  ]) {
    const bounds = maskBounds(mask.alpha, mask)
    for (const task of ['replace', 'remove', 'restore'] as const) {
      const baseline = focusBox(mask.alpha, mask, task)
      const smallRegion = generationBox(mask, task, size(1536, 1024))
      assert.deepEqual(smallRegion, baseline)
      const hd = generationBox(mask, task, full)
      assert.ok(hd.x >= 0 && hd.y >= 0 && hd.x + hd.w <= 1 + 1e-9 && hd.y + hd.h <= 1 + 1e-9)
      assert.ok(hd.x * mask.width <= bounds.x + 1e-8 && hd.y * mask.height <= bounds.y + 1e-8)
      assert.ok(
        (hd.x + hd.w) * mask.width >= bounds.r - 1e-8 && (hd.y + hd.h) * mask.height >= bounds.b - 1e-8,
      )
      assert.ok(hd.w * hd.h <= baseline.w * baseline.h + 1e-8)
    }
  }
  const thin = rectangle(380, 280, 745, 60)
  const a = focusBox(thin.alpha, thin, 'restore'),
    b = generationBox(thin, 'restore', full)
  assert.ok(b.w * b.h < a.w * a.h * 0.65)
})

test('取样预算按旋转后的整张原片检查，只有编码像素不足才读取高分辨率原片', () => {
  const part = { x: 0.2, y: 0.1, w: 0.32, h: 0.36 }
  const high = samplingSource(preview, null, part, size(1280, 1280), full, full, fast, false)
  assert.equal(high.original, true)
  assert.deepEqual(size(high.width, high.height), generatedTarget(full, part))
  assert.equal(samplingSource(preview, null, part, size(640, 512), full, full, fast, false).original, false)
  assert.equal(
    samplingSource(preview, null, part, size(1280, 1280), full, full, small, true).constrained,
    true,
  )
  const cropped = samplingSource(
    preview,
    { ...entire, w: 0.5, h: 0.5 },
    part,
    size(1280, 1280),
    size(3020, 2016),
    full,
    small,
    true,
  )
  assert.equal(cropped.original, false)
  assert.equal(cropped.width, 492)
  assert.equal(
    samplingSource(preview, null, part, size(1280, 1280), full, size(17000, 2000), fast, false).original,
    false,
  )
})

test('超分目标取实际选区或摆放尺寸，生成像素充足、纯文生图时不开启', () => {
  const base = diffusionSize(1.5, 1024)
  const tiny = generatedTarget(full, { x: 0.05, y: 0.01, w: 0.12, h: 0.15 })!
  assert.ok(tiny.width < base.width && tiny.height < base.height)
  assert.equal(upscalePlan(base, tiny, fast), undefined)
  assert.equal(upscalePlan(base, size(base.width + 6, base.height + 8), fast), undefined)
  assert.equal(upscalePlan(base, undefined, fast), undefined)
  assert.deepEqual(
    generatedTarget(full, entire, { x: 0.3, y: 0.3, size: 0.25 }, size(400, 200)),
    size(1510, 755),
  )
  assert.equal(upscalePlan(full, full, fast), undefined)
})

test('透明素材按去留白后的实际摆放尺寸判断，大画幅蒙版、场景与扩图按输出目标判断', () => {
  const object = size(410, 615)
  const placed = (size: number) => generatedTarget(full, entire, { x: 0.48, y: 0.5, size }, object)
  assert.equal(upscalePlan(object, placed(0.04), fast), undefined)
  const placedLarge = upscalePlan(object, placed(0.28), fast)!
  assert.deepEqual(placedLarge.target, size(1691, 2537))
  assert.ok(placedLarge.steps.length >= 2)
  for (const mode of ['edit', 'background', 'extend'] as const) {
    const target = generatedTarget(mode === 'extend' ? size(7248, 4032) : full, entire)!
    const native = diffusionSize(target.width / target.height, 1280)
    const plan = upscalePlan(native, target, fast)!
    assert.deepEqual(plan.target, target)
    if (mode === 'extend') {
      // A further network pass for the remaining 5% enlargement would
      // soften the whole extension. Keep the residual visible in the UI.
      assert.equal(plan.limited, true)
      assert.deepEqual(plan.result, size(6902, 3840))
    } else assert.deepEqual(plan.result, target)
    assert.ok(plan.steps.length > 1)
  }
  for (const model of ['detail', 'quick'] as const) {
    const measured = model === 'detail' ? [60, 35, 20] : [35, 25, 15]
    for (let i = 0; i < 3; i++) {
      assert.equal(detailStrength(model, i, false), measured[i])
      assert.ok(detailStrength(model, i, true) < measured[i])
    }
    assert.throws(() => detailStrength(model, 3, false))
  }
})

test('按原尺寸规划一至三轮分块网络，过大时限制预算并明确剩余插值', () => {
  const fitted = upscalePlan(diffusionSize(1.5, 1536), full, fast)!
  assert.equal(fitted.steps.length, 2)
  assert.deepEqual(fitted.result, full)
  assert.equal(fitted.limited, false)
  const low = upscalePlan(diffusionSize(1.5, 768), full, small, true)!
  assert.equal(low.steps.length, 1)
  assert.equal(low.limited, true)
  assert.ok(low.result.width <= low.steps[0].width * 2)
  const smallGain = upscalePlan(size(1024, 1024), size(1301, 1301), fast)!
  assert.equal(smallGain.steps.length, 1)
  assert.deepEqual(smallGain.result, size(1301, 1301))
  for (const hw of [fast, small, undefined])
    for (const resolution of [512, 768, 1024, 1280, 1536]) {
      for (let i = 2; i <= 120; i++) {
        const input = diffusionSize(i / 10, resolution)
        const target = size(10000, Math.round(100000 / i))
        const plan = upscalePlan(input, target, hw)
        if (!plan) continue
        assert.ok(area(plan.result) <= 48000000)
        assert.ok(plan.result.width <= target.width && plan.result.height <= target.height)
        for (const step of plan.steps)
          assert.ok(detailTiles(step, 'detail').every(({ x, y }) => supportsDetail(x.input, y.input)))
        const last = plan.steps.at(-1)!
        assert.ok(plan.result.width <= 2 * last.width && plan.result.height <= 2 * last.height)
      }
    }
})

test('相机 2435 万与 4544 万像素目标不交给扩散模型，分片结果达到完整目标尺寸', () => {
  for (const camera of [full, size(8256, 5504)]) {
    for (const level of [1024, 1280, 1536]) {
      const native = diffusionSize(camera.width / camera.height, level)
      assert.ok(area(native) <= 2400000)
      const plan = upscalePlan(native, camera, fast)!
      assert.deepEqual(plan.result, camera)
      assert.equal(plan.limited, false)
      assert.ok(plan.steps.length <= 3)
      for (const model of ['quick', 'detail'] as const)
        for (const input of plan.steps) {
          let covered = 0
          for (const tile of detailTiles(input, model)) {
            const { x, y } = tile
            assert.ok(supportsDetail(x.input, y.input))
            assert.ok(x.input * y.input < 2100000)
            covered += x.length * y.length
            const anchor = transparentCorner(tile)
            if (anchor) {
              const outside = (pos: number, axis: typeof x) =>
                pos + 34 < axis.start - axis.origin || pos - 34 >= axis.start - axis.origin + axis.length
              assert.ok(outside(anchor.x, x) || outside(anchor.y, y))
            }
          }
          assert.equal(covered, area(input))
        }
    }
  }
})

test('大图分片与整图共用邻域和透明插值，模拟两种卷积核时切缝逐像素一致', async () => {
  const width = 1280,
    height = 43
  const rgba = new Uint8Array(width * height * 4)
  for (let i = 0; i < width * height; i++) {
    rgba.set([i % 255, (i * 11) % 255, (i * 31) % 255, i === 55 ? 0 : 255], i * 4)
  }
  const bytes = new Float32Array(512 * 512 * 3)
  for (const model of ['quick', 'detail'] as const) {
    const radius = model === 'detail' ? 34 : 13
    const run = async (input: Float32Array) => {
      for (let c = 0; c < 3; c++)
        for (let y = 0; y < 128; y++)
          for (let x = 0; x < 128; x++) {
            const start = c * 128 * 128 + y * 128
            const average =
              (input[start + Math.max(0, x - radius)] + input[start + Math.min(127, x + radius)]) / 2
            for (let v = 0; v < 4; v++) {
              const p = c * 512 * 512 + (4 * y + v) * 512 + 4 * x
              bytes.fill(average, p, p + 4)
            }
          }
      return bytes
    }
    const settings = { model: model === 'detail' ? 'real' : 'quick', strength: 48, run }
    const expected = await upscale({ rgba, width, height, ...settings })
    const out = new Uint8ClampedArray(expected.rgba.length)
    for (const tile of detailTiles({ width, height }, model)) {
      const { x, y } = tile
      const sample = new Uint8Array(x.input * y.input * 4)
      for (let j = 0; j < y.input; j++) {
        const k = ((y.origin + j) * width + x.origin) * 4
        sample.set(rgba.subarray(k, k + x.input * 4), j * x.input * 4)
      }
      const anchor = transparentCorner(tile)
      if (anchor) sample[4 * (anchor.y * x.input + anchor.x) + 3] = 0
      const part = await upscale({ rgba: sample, width: x.input, height: y.input, ...settings })
      for (let v = 0; v < 2 * y.length; v++) {
        const p = ((2 * (y.start - y.origin) + v) * 2 * x.input + (x.start - x.origin) * 2) * 4
        out.set(part.rgba.subarray(p, p + x.length * 8), ((2 * y.start + v) * 2 * width + x.start * 2) * 4)
      }
    }
    assert.equal(
      out.findIndex((value, i) => value !== expected.rgba[i]),
      -1,
    )
  }
})

test('超分透明素材分块保护原始透明孔和半透明度，分块及整图处理一致', () => {
  const source = size(3, 2)
  const alpha = Uint8Array.from([255, 0, 127, 0, 200, 255])
  const full = new Uint8ClampedArray(12 * 8 * 4).fill(255)
  const blocks = full.slice()
  protectAlpha(full, 12, 0, 8, source, alpha)
  for (let y = 0; y < 8; y += 3) protectAlpha(blocks.subarray(y * 48, (y + 3) * 48), 12, y, 8, source, alpha)
  assert.deepEqual(blocks, full)
  for (let y = 0; y < 8; y++)
    for (let x = 0; x < 12; x++) {
      const p = (y * 12 + x) * 4
      const a = alpha[Math.floor(y / 4) * 3 + Math.floor(x / 4)]
      assert.equal(full[p + 3], a)
      if (a === 0) assert.deepEqual([...full.slice(p, p + 4)], [0, 0, 0, 0])
    }
  assert.throws(() => protectAlpha(full, 12, 1, 8, source, alpha))
})
