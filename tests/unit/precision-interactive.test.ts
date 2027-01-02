import assert from 'node:assert/strict'
import test from 'node:test'
import { blank } from '../../src/core/model.ts'
import { sameEdit } from '../../src/core/equality.ts'
import { developDefaults } from '../../src/engine/develop/settings.ts'
import { gradePlan, prepareGrade, renderCpu, type SkinCache } from '../../src/engine/precision/cpu.ts'
import { previewNoise } from '../../src/engine/precision/noisePreview.ts'
import { makeProxy } from '../../src/engine/precision/proxy.ts'
import type { LinearSurface } from '../../src/engine/precision/surface.ts'

const stable: LinearSurface = {
  width: 2560, height: 16, scale: 1,
  data: Uint16Array.from({ length: 2560 * 16 * 3 }, (_, i) => i * 179),
}
test('不同白平衡倍率的 RAW 和 sRGB 共用固定网格，拖动与归零不重复缩小或重建底图', () => {
  for (const source of [stable, { ...stable, scale: 1.615234375 }, { ...stable, transfer: 'srgb' as const }]) {
    const original = source.data.slice()
    const cache: SkinCache = {}
    const edit = blank()
    Object.assign(edit.values, { temp: 15, highlights: -18, exposure: .42, even: 50 })
    edit.rotation = 1
    edit.mirror = true
    const render = (smooth: number) => {
      const change = { ...edit, values: { ...edit.values, smooth } }
      const next = prepareGrade({ input: source, edit: change }, cache)
      assert.deepEqual([next.input.width, next.input.height], [source.height, source.width])
      assert.deepEqual(renderCpu(next.input, next.edit, 0), renderCpu(source, change, 0))
      assert.deepEqual(source.data, original)
      return next.input
    }
    const first = render(0)
    for (const value of [22, 85, 100, 0]) assert.equal(render(value), first)
    edit.values.temp = 30
    assert.equal(render(55) === first, source.transfer === 'srgb')
  }
})

test('缺省的调色和肤色分量按零处理，拆分处理不改变 RAW 的结果', () => {
  const input = { ...stable, scale: 1.615234375 }
  const edit = blank()
  edit.values.smooth = 43
  const expected = renderCpu(input, edit, 0)
  for (const key of ['even', 'brighten', 'temp', 'tint', 'exposure']) Reflect.deleteProperty(edit.values, key)
  const prepared = prepareGrade({ input, edit })
  assert.deepEqual(renderCpu(prepared.input, prepared.edit, 0), expected)
})

test('视窗改色沿用已修饰的 RGB16 底图，显影、方向与白平衡按实际计算顺序失效', () => {
  const edit = blank()
  edit.softExposure = false
  edit.rotation = 1
  edit.mirror = true
  edit.crop = { x: .125, y: .25, w: .75, h: .5 }
  edit.develop = { ...developDefaults, clarity: 42, texture: 38 }
  for (const source of [stable, { ...stable, scale: 1.615234375 }, { ...stable, transfer: 'srgb' as const }]) {
    const protect = !source.transfer
    for (const smooth of [0, 60]) {
      const base = { ...edit, values: { ...edit.values, smooth, exposure: .5 } }
      const { input } = prepareGrade({ input: source, edit: base })
      const { params } = gradePlan(base, protect)
      const change = { ...base, values: { ...base.values, contrast: 30, smooth: smooth / 2 } }
      const hit = gradePlan(change, protect)
      assert.deepEqual(hit.params, params)
      assert.deepEqual(renderCpu(input, hit.grade, 0), renderCpu(source, change, 0))
      assert.equal(hit.grade.develop?.clarity ?? 0, 0)
      const ev = { ...change, values: { ...change.values, exposure: .8, temp: 15 } }
      assert.equal(sameEdit(gradePlan(ev, protect).params, params), !(protect && smooth))
      const next = { ...base, develop: { ...edit.develop, clarity: 12 } }
      assert.notDeepEqual(gradePlan(next, protect).params, params)
      if (smooth) assert.notDeepEqual(gradePlan({ ...base, mirror: false }, protect).params, params)
    }
  }
})

test('GPU 草稿最后一步的整数舍入与 sRGB 画布覆盖全部 16 位码值', () => {
  const pixels = Uint8ClampedArray.from({ length: 65536 }, (_, i) => i / 257)
  for (let i = 0; i < pixels.length; i++) assert.equal(Math.floor((i + 128) / 257), pixels[i])
})

test('拖动、松手和撤销共用完整去噪结果，同尺寸换图后重新推理', async () => {
  const { port1, port2 } = new MessageChannel()
  let calls = 0
  port1.onmessage = ({ data }) => {
    calls++
    port1.postMessage(data.rgb16, [data.rgb16.buffer])
  }
  try {
    const prepare = previewNoise()
    const edit = { ...blank(), develop: { ...developDefaults, neural: 52, luminance: 20 } }
    const link = { port: port2, compact: true }
    const input = makeProxy(stable, 320)
    const drag = () => prepare(input, edit, false, true, link)
    const first = await drag()
    assert.equal(prepare.denoised(), undefined)
    assert.equal((await drag()).input, first.input)
    assert.equal((await prepare(input, edit, false, false, link)).input, first.input)
    assert.ok(prepare.denoised())
    await prepare(input, blank(), false, false)
    assert.equal(prepare.denoised(), undefined)
    assert.equal((await drag()).input, first.input)
    assert.equal(calls, 1)
    const other = { ...input, data: new Uint16Array(input.data.length) }
    const next = await prepare(other, edit, false, false, link)
    assert.equal(calls, 2)
    assert.deepEqual(next.input.data, other.data)
  } finally {
    port1.close()
    port2.close()
  }
})
