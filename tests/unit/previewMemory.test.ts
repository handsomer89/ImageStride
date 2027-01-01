import assert from 'node:assert/strict'
import { setImmediate } from 'node:timers/promises'
import test from 'node:test'
import { rawDecodeBudget, effectBudget, memoryMonitor, reservePreviewMemory, smoothMemory } from '../../src/engine/previewMemory.ts'

const memory = (availableGiB: number) => ({ ramGiB: 16, availableGiB })
test('memory pressure shrinks immediately, grows slowly, and invalid readings fail closed', () => {
  assert.deepEqual(smoothMemory(memory(9), memory(2)), memory(2))
  assert.deepEqual(smoothMemory(memory(2), memory(9)), memory(2.5))
  assert.equal(smoothMemory(memory(2), memory(NaN)), undefined)
  assert.equal(smoothMemory(memory(2), undefined), undefined)
  for (const budget of [effectBudget(memory(2), 1024 ** 3, false),
    effectBudget(undefined, 0, false), effectBudget(memory(15), 0, true)]) {
    assert.deepEqual(budget, { layers: 0, effects: 0 })
  }
  const normal = effectBudget(memory(15), 0, false)
  const roomy = effectBudget({ ramGiB: 64, availableGiB: 40 }, 0, false)
  assert.ok(roomy.layers > normal.layers && roomy.effects > normal.effects)
  assert.equal(roomy.effects, 3.5 * 1024 ** 3)
  assert.equal(effectBudget(memory(15), 8 * 1024 ** 3, false).effects, effectBudget(memory(7), 0, false).effects)
})

test('普通 RAW 预算响应保留水位、前台预约和后台状态', () => {
  const GiB = 1024 ** 3
  const normal = rawDecodeBudget(memory(6), 0, false)
  assert.ok(normal > rawDecodeBudget(memory(6), GiB, false))
  assert.ok(normal > rawDecodeBudget(memory(6), 0, true))
  assert.equal(rawDecodeBudget(memory(2), GiB, false), 0)
  assert.equal(rawDecodeBudget({ ramGiB: 32, availableGiB: 3 }, 0, false), 0)
  assert.equal(rawDecodeBudget(undefined, 0, false), 0)
})

test('regular and precision subscribers share a sample and respect reservations made during IPC', async () => {
  let reads = 0
  const monitor = memoryMonitor(async () => { reads++; return memory(10) })
  const a: number[] = [], b: number[] = []
  const stop = [a,b].map(list => monitor((m, working) => list.push((m?.availableGiB ?? 0) - working)))
  const release = reservePreviewMemory(4)
  try {
    await setImmediate()
    assert.equal(reads, 1)
    assert.deepEqual(a, [0, -4, 6])
    assert.deepEqual(a, b)
    release()
    assert.equal(b.at(-1), 10)
    stop[1]()
    const done = reservePreviewMemory(3)
    done()
    assert.equal(b.length, 4)
    assert.equal(a.length, 6)
  } finally {
    release()
    stop[0]()
  }
})
