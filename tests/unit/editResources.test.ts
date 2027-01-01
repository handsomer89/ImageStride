import assert from 'node:assert/strict'
import { test } from 'node:test'
import { blank } from '../../src/core/model.ts'
import { RecentRegions } from '../../src/features/editor/inspectionQueue.ts'
import { RasterBudget } from '../../src/engine/rasterBudget.ts'
import { renderCpu, type SkinCache } from '../../src/engine/precision/cpu.ts'

test('large rasters share a byte budget, prioritize active edits, release on failure and drop cancelled work', async () => {
  const pool = new RasterBudget()
  const GiB = 1024 ** 3
  const host = { ramGiB: 16, availableGiB: 8 }
  const gate = Promise.withResolvers<void>()
  const unpin = pool.retain(GiB)
  const order: number[] = []
  const active = pool.run(3 * GiB, host, undefined, () => gate.promise)
  const cancel = new AbortController()
  const skip = pool.run(4 * GiB, host, cancel.signal, async () => { order.push(-1) })
  const exportJob = pool.run(3 * GiB, host, undefined, async waited => { assert.ok(waited); order.push(2) })
  const edit = pool.run(4 * GiB, host, undefined, async () => { order.push(1); throw Error('worker') }, true)
  await assert.rejects(pool.run(3 * GiB, host, undefined, async () => true, false, true), /资源不足/)
  cancel.abort()
  await assert.rejects(skip, { name: 'AbortError' })
  assert.deepEqual(order, [])
  gate.resolve()
  await assert.rejects(edit, /worker/)
  await Promise.all([exportJob, active])
  assert.deepEqual(order, [1, 2])
  unpin()
  unpin()
  const concurrent = Promise.withResolvers<void>()
  const large = pool.run(4 * GiB, host, undefined, () => concurrent.promise)
  await pool.run(2 * GiB, host, undefined, async waited => assert.equal(waited, false))
  concurrent.resolve()
  await large
  assert.equal(await pool.run(7 * GiB, host, undefined, async () => 1), 1)
})

test('recent detail windows require exact bounds and return ownership once, without joining tiles', () => {
  const closed: number[] = []
  const regions = new RecentRegions<{ width: number; height: number; id: number }>(800, f => closed.push(f.id))
  const put = (x: number, w = 10) => regions.store({ x, y: 0, w, h: 10 }, { width: w, height: 10, id: x })
  put(0)
  put(10)
  put(20)
  assert.equal(regions.take({ x: 10, y: 0, w: 9, h: 10 }), undefined)
  assert.equal(regions.take({ x: 10, y: 0, w: 10, h: 10, grid: { width: 70, height: 55 } }), undefined)
  assert.equal(regions.take({ x: 10, y: 0, w: 10, h: 10 })?.id, 10)
  put(30, 11)
  put(40, 30)
  regions.clear()
  assert.deepEqual(closed, [0, 20, 40, 30])
})

test('RGB16 skin reuse preserves every code, invalidates on RAW WB/EV, skin, orientation and source changes', () => {
  const data = Uint16Array.from({ length: 96 * 72 * 3 }, (_, i) => 17713 + i * 811)
  const original = data.slice()
  const source = { data, width: 96, height: 72, scale: 2 as const }
  const cache: SkinCache = {}
  let edit = blank()
  edit.softExposure = false
  edit.values.smooth = 24
  const render = (input = source) => {
    const actual = renderCpu(input, edit, 0, 17, cache)
    assert.deepEqual(actual, renderCpu(input, edit, 0, 17))
    assert.deepEqual(original, data)
    assert.ok(cache.last)
    return cache.last.result
  }
  let last = render()
  edit = { ...edit, values: { ...edit.values, contrast: 38, saturation: -22 } }
  assert.equal(render(), last)
  for (const values of [{ exposure: 1 }, { temp: -8 }, { smooth: 18 }]) {
    edit = { ...edit, values: { ...edit.values, ...values } }
    const next = render()
    assert.notEqual(next, last)
    last = next
  }
  edit = { ...edit, mirror: true }
  const mirrored = render()
  assert.notEqual(mirrored, last)
  assert.notEqual(render({ ...source, data: data.slice() }), mirrored)
})
