import assert from 'node:assert/strict'
import test from 'node:test'
import { resolveChoice } from '../../src/core/strategies.ts'
import { entire, diffusionSize } from '../../src/engine/generation/geometry.ts'
import { area, detailTiles, upscalePlan } from '../../src/engine/generation/quality.ts'
import { supportsDetail } from '../../src/engine/masks/detail.ts'
import {
  backgroundDetailPlan,
  backgroundDetailStatus,
} from '../../src/features/generation/backgroundDetail.ts'

const choice = (upscale: string, ...ready: string[]) =>
  resolveChoice('upscale', { upscale }, (id) => ready.includes(id))
const both = choice('detail', 'quick', 'detail')
const photo = { width: 6040, height: 4032 }
const hardware = { ramGiB: 32, vramGiB: 16, availableGiB: 12 }
const defaults = { keep: true, enabled: true, output: photo, hardware }
const candidate = {
  workflow: { mode: 'background' as const },
  image: diffusionSize(photo.width / photo.height, 1024),
  box: entire,
}

test('按本机生效的超清算法处理，显示回退，尊重经典和无模型选择', () => {
  const request = (models: ReturnType<typeof choice>) => backgroundDetailPlan(candidate, defaults, models)
  assert.equal(request(both)?.model, 'detail')
  assert.equal(request(choice('quick', 'quick', 'detail'))?.model, 'quick')
  const fallback = choice('detail', 'quick')
  assert.equal(request(fallback)?.model, 'quick')
  assert.equal(backgroundDetailStatus(defaults, fallback), '改用 QuickSRNet')
  const classic = choice('bicubic', 'quick', 'detail')
  assert.equal(request(classic), undefined)
  assert.equal(backgroundDetailStatus(defaults, classic), '已选经典')
  assert.equal(request(choice('detail')), undefined)
  assert.equal(request(choice('quick')), undefined)
})

test('仅处理成功的整幅换背景结果，关闭自动超分或关闭原片合成时跳过', () => {
  assert.equal(backgroundDetailPlan(undefined, defaults, both), undefined)
  for (const mode of ['edit', 'fill', 'insert', 'draw', 'extend'] as const) {
    assert.equal(backgroundDetailPlan({ ...candidate, workflow: { mode } }, defaults, both), undefined)
  }
  const patch = { ...candidate, box: { x: 0.1, y: 0.1, w: 0.8, h: 0.8 } }
  assert.equal(backgroundDetailPlan(patch, defaults, both), undefined)
  for (const change of [{ enabled: false }, { keep: false }, { output: undefined }])
    assert.equal(backgroundDetailPlan(candidate, { ...defaults, ...change }, both), undefined)
})

test('原生已足够、潜空间取整误差和超出原片合成上限都不启动超分', () => {
  const { width, height } = candidate.image
  for (const output of [
    candidate.image,
    { width: 439, height: 291 },
    { width: width + 16, height: height + 16 },
    { width: 8001, height: 8000 },
    { width: 16385, height: 2000 },
  ])
    assert.equal(backgroundDetailPlan(candidate, { ...defaults, output }, both), undefined)
})

test('24 MP 和 45 MP 背景复用原片分块计划，节省显存时仅做一轮并标出尺寸不足', () => {
  for (const output of [photo, { width: 8256, height: 5504 }]) {
    const input = { ...defaults, output }
    const { plan, model } = backgroundDetailPlan(candidate, input, both)!
    assert.deepEqual(plan, upscalePlan(candidate.image, output, hardware))
    assert.deepEqual(plan.result, output)
    for (const step of plan.steps)
      assert.ok(detailTiles(step, model).every(({ x, y }) => supportsDetail(x.input, y.input)))
    const compact = backgroundDetailPlan(candidate, { ...input, compact: true }, both)!
    assert.equal(compact.plan.steps.length, 1)
    assert.equal(compact.plan.limited, true)
    assert.ok(area(compact.plan.result) <= 9600000)
  }
})
