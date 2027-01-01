import assert from 'node:assert/strict'
import test from 'node:test'
import { GpuBudget, tileBytes, presentationBytes } from '../../src/engine/precision/gpuBudget.ts'
import { effectBudget, effectStep, sampleInterval } from '../../src/engine/previewMemory.ts'

const tile = tileBytes(3072, 2052)
const normal = effectBudget({ ramGiB: 32, availableGiB: 12 }, 0, false).effects
const gpu = { kind: 'webgpu' as const, adapter: 'test', intermediate: 'test' }

test('按真实网格为分块和单个显示面记账，输出释放预留且低预算撤销在途任务', () => {
  const budget = new GpuBudget()
  const screen = presentationBytes(3072, 2052)
  assert.ok(tileBytes(800, 600) < tile)
  assert.equal(tile, tileBytes(6024, 4024))
  assert.ok(tile + screen + 3072 * 2052 * 6 <= normal, '同一预算应容纳处理后的 RGB16 人像')
  assert.ok(2 * tile + screen <= normal, '充足余量可同时显示预览和处理输出')
  budget.update(normal)
  const preview = budget.request(tile)
  assert.ok(typeof preview === 'object')
  let cancelled = 0
  const output = budget.request(tile, () => cancelled++)
  assert.ok(typeof output === 'object')
  assert.equal(budget.allowance(), normal - tile)
  budget.update(2 * tile)
  assert.equal(budget.request(tile, assert.fail), 'memory')
  budget.update(normal)
  output.release()
  output.release()
  assert.equal(budget.allowance(), normal)
  const next = budget.request(tile, () => cancelled++)
  assert.ok(typeof next === 'object')
  budget.update(tile)
  assert.equal(cancelled, 1)
  assert.equal(budget.allowance(), tile)
  budget.update(0)
  next.result(gpu)
  preview.result(gpu)
  assert.equal(cancelled, 1)
  assert.equal(budget.request(tile), 'memory')
})

test('零预算、微量预算、门槛抖动均不探测，余量稳定后单飞，失败退避且成功复位', t => {
  let now = 0
  t.mock.method(performance, 'now', () => now)
  const budget = new GpuBudget()
  for (const bytes of [0, effectStep, tile - 1, tile, tile + effectStep - 1]) {
    budget.update(bytes)
    now += 10 * sampleInterval
    assert.equal(budget.request(tile), 'memory')
  }
  budget.update(normal)
  now += sampleInterval - 1
  assert.equal(budget.request(tile), 'memory')
  budget.update(tile)
  budget.update(normal)
  for (const [i, delay] of [1, 1, 2, 4, 8, 16, 16].entries()) {
    now += delay * sampleInterval - 1
    assert.equal(budget.request(tile), i === 0 ? 'memory' : 'device')
    now++
    const probe = budget.request(tile)
    assert.ok(typeof probe === 'object' && probe.probe)
    assert.equal(typeof budget.request(tile, assert.fail), 'string')
    probe.result({ kind: 'cpu', reason: 'device' })
    probe.release()
  }
  now += 16 * sampleInterval
  const recovered = budget.request(tile)
  assert.ok(typeof recovered === 'object' && recovered.probe)
  recovered.result(gpu)
  recovered.release()
  const normalJob = budget.request(tile)
  assert.ok(typeof normalJob === 'object' && !normalJob.probe)
  normalJob.release()
})
