import assert from 'node:assert/strict'
import { setImmediate } from 'node:timers/promises'
import test from 'node:test'
import { effectBudget, memoryMonitor, reservePreviewMemory, smoothMemory } from '../../src/engine/previewMemory.ts'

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
  assert.deepEqual(effectBudget(memory(15), 0, false), { layers: 96 * 1024 ** 2, effects: 192 * 1024 ** 2 })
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
