import test from 'node:test'
import assert from 'node:assert/strict'
import {
  layerBox,
  sanitizePlacement,
  inspectLayer,
  materialBounds,
  constrainAlpha,
} from '../../src/engine/generation/alpha.ts'
import { blendStrip, cleanMatte } from '../../src/engine/generation/edges.ts'
import {
  defaults,
  instruction,
  isolatedRegion,
  readWorkflow,
  sampling,
  saveWorkflow,
  templateFor,
} from '../../src/engine/generation/workflow.ts'
import { canComposite, extended } from '../../src/engine/generation/geometry.ts'

function image(width: number, height: number, bytes?: number[]) {
  return {
    width,
    height,
    data: new Uint8ClampedArray(bytes ?? Array(width * height * 4).fill(0)),
  } as ImageData
}
test('原生透明通道只依赖覆盖率，不按绿色、白色或黑色抠像', () => {
  const data = new Uint8ClampedArray([0, 255, 0, 255, 255, 255, 255, 128, 0, 0, 0, 253, 0, 128, 14, 250])
  constrainAlpha(data, new Uint8Array([255, 128, 249, 0]))
  assert.deepEqual([...data], [0, 255, 0, 255, 255, 255, 255, 128, 0, 0, 0, 249, 0, 0, 0, 0])
  assert.throws(() => constrainAlpha(data, new Uint8Array(3)))
})
test('模型若画错区域或者根本没有透明底，必须得到不同结果', () => {
  const src = new Uint8Array(4 * 128)
  for (let i = 0; i < 96; i++) src[4 * i + 3] = 255
  const a = src.slice()
  assert.equal(inspectLayer(a, src).kind, 'native')
  a.fill(255, 96 * 4, 112 * 4)
  assert.equal(inspectLayer(a, src).kind, 'bounded')
  assert.equal(inspectLayer(a.fill(255), src).kind, 'selection')
  assert.throws(() => inspectLayer(a.fill(0), src), /不匹配/)
})
test('添加物件只裁去透明留白，不把画布上几乎不可见的噪声作为轮廓', () => {
  const frame = image(40, 40)
  frame.data[3] = 2
  for (let y = 10; y < 24; y++) for (let x = 10; x < 20; x++) frame.data[(y * 40 + x) * 4 + 3] = 220
  assert.deepEqual(materialBounds(frame), { x: 8, y: 8, width: 14, height: 18 })
  assert.equal(frame.data[3], 0)
  assert.throws(() => materialBounds(image(10, 10)))
  assert.throws(() => materialBounds(image(10, 10, Array(400).fill(255))))
  const placement = sanitizePlacement({ x: 1.1, y: -0.02, size: 0.25 })
  assert.deepEqual(placement, { x: 1, y: 0, size: 0.25 })
  assert.deepEqual(layerBox({ width: 800, height: 500 }, { width: 640, height: 320 }, placement), {
    x: 700,
    y: -50,
    width: 200,
    height: 100,
  })
})
test('照片工作流保存位置、保留 INT4 采样表，非法坐标不会写入', () => {
  const w = {
    ...templateFor('insert'),
    variant: 'turbo4' as const,
    placement: { x: 0.2, y: 0.5, size: 0.35 },
  }
  assert.deepEqual(readWorkflow(saveWorkflow(w)), w)
  assert.deepEqual(sampling(w), { steps: 8, cfg: 1 })
  assert.throws(() => saveWorkflow({ ...w, placement: { x: 0.5, y: -1, size: 0.2 } }))
  assert.throws(() => saveWorkflow({ ...w, placement: { ...w.placement, path: 'remote' } } as typeof w))
  assert.throws(() => saveWorkflow({ ...defaults, placement: w.placement }))
  for (const region of ['clothing', 'sky', 'background'] as const) {
    const flow = { ...defaults, region }
    assert.ok(isolatedRegion(flow))
    assert.match(instruction(flow, false), /alpha channel/)
  }
  assert.ok(!isolatedRegion(templateFor('fill')))
  assert.doesNotMatch(instruction(templateFor('draw'), false), /alpha channel/)
})
test('只校正背景半透明边缘，保留原片和不透明区域', () => {
  const src = image(3, 1, [50, 50, 50, 255, 85, 130, 85, 255, 120, 210, 120, 255])
  const old = src.data.slice()
  const dst = image(3, 1, [80, 81, 82, 255, 100, 100, 100, 255, 120, 120, 120, 255])
  cleanMatte(src, dst, new Uint8Array([0, 128, 255]))
  assert.deepEqual(src.data, old)
  assert.deepEqual([...dst.data.slice(0, 4)], [80, 81, 82, 255])
  assert.deepEqual([...dst.data.slice(8)], [120, 120, 120, 255])
  assert.ok(dst.data[5] < dst.data[4])
})
test('透明天空小幅缩边时借用邻近霞光，保留细发明暗和手动擦掉的区域', () => {
  const src = image(4, 1, [32, 40, 37, 255, 95, 120, 144, 255, 153, 186, 227, 255, 155, 185, 225, 255])
  const dst = image(4, 1, [0, 0, 0, 0, 0, 0, 0, 0, 150, 114, 108, 43, 245, 181, 179, 255])
  const alpha = new Uint8Array([0, 125, 200, 255])
  const fallback = image(4, 1, [...dst.data])
  cleanMatte(src, dst, alpha, true)
  constrainAlpha(dst.data, alpha)
  assert.deepEqual([...dst.data.slice(0, 4)], [0, 0, 0, 0])
  assert.deepEqual([...dst.data.slice(4, 8)], [185, 116, 98, 125])
  assert.equal(dst.data[11], 200)
  assert.deepEqual([...dst.data.slice(12)], [245, 181, 179, 255])
  cleanMatte(src, fallback, alpha)
  assert.equal(fallback.data[7], 0)
  const isolated = image(4, 1)
  cleanMatte(src, isolated, alpha, true)
  assert.ok(!isolated.data.some(Boolean))
})

test('扩图各方向只修正边界外侧，保留幅面中心和远端内容', () => {
  for (const vertical of [false, true])
    for (const leading of [false, true]) {
      const area = image(
        vertical ? 11 : 1,
        vertical ? 1 : 11,
        Array.from({ length: 44 }, (_, i) => (i % 4 === 3 ? 255 : 80)),
      )
      blendStrip(area, image(1, 1, [110, 110, 110, 255]), vertical, leading)
      assert.equal(area.data[(leading ? 10 : 0) * 4], 80)
      assert.equal(area.data[(leading ? 9 : 1) * 4], 110)
      assert.ok(area.data[(leading ? 0 : 10) * 4] < 84)
    }
  assert.ok(canComposite(extended({ width: 6000, height: 4000 }, { extend: 25, side: 'all' })))
  assert.ok(!canComposite(extended({ width: 6000, height: 4000 }, { extend: 100, side: 'all' })))
  assert.ok(!canComposite({ width: 16385, height: 100 }))
})
