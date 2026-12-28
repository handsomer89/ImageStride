import assert from 'node:assert/strict'
import test from 'node:test'
import { createSaveQueue } from '../../src/platform/saveQueue.ts'
import type { Library } from '../../src/core/model.ts'

const snapshot = (name: string): Library => ({
  active: 'p',
  projects: [{ id: 'p', name, photos: [], current: '' }],
  presets: [],
})

test('重开不重写已存快照，新建、初始化预设和编辑仍可正常保存', async () => {
  const writes: Library[] = []
  const queue = createSaveQueue(async (library) => {
    writes.push(library)
  })
  const existing = queue.restored(snapshot('本地图库'))
  await queue.save(existing)
  assert.equal(writes.length, 0)
  const seeded = { ...existing, presetEdition: 2 as const }
  await queue.save(seeded)
  await queue.save(seeded)
  const added = snapshot('新工作区')
  await queue.save(added)
  await queue.save(existing)
  assert.deepEqual(writes, [seeded, added, existing])
})

test('写入中只保留最新的等待快照，关闭时等待后续保存完成', async () => {
  const started = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const writes: string[] = []
  const queue = createSaveQueue(async (library) => {
    const name = library.projects[0].name
    writes.push(name)
    if (name === '0') {
      started.resolve()
      await release.promise
    }
  })
  const first = queue.save(snapshot('0'))
  await started.promise
  const closing = queue.flush()
  const second = queue.save(snapshot('1'))
  for (let i = 2; i <= 100; i++) assert.equal(queue.save(snapshot(String(i))), second)
  assert.deepEqual(writes, ['0'])
  release.resolve()
  await closing
  assert.deepEqual(writes, ['0', '100'])
  await Promise.all([first, second])
})

test('移出照片独立提交，前后快照分开合并，移出成功后不重复写入', async () => {
  const writes: string[] = []
  const queue = createSaveQueue(async (library) => {
    writes.push(library.projects[0].name)
  })
  const before = queue.save(snapshot('1'))
  const next = snapshot('2')
  const removal = queue.remove(next, async (library) => {
    assert.equal(library, next)
    writes.push('移出')
  })
  const refresh = queue.save(next)
  await Promise.all([before, removal, refresh])
  assert.deepEqual(writes, ['1', '移出'])
  await Promise.all([queue.save(snapshot('3')), queue.remove(snapshot('4')), queue.save(snapshot('5'))])
  assert.deepEqual(writes, ['1', '移出', '3', '4', '5'])
})

test('未确认的快照可原样重试，关闭时报告最后一次失败', async () => {
  let attempts = 0
  const queue = createSaveQueue(async () => {
    if (++attempts === 1) throw Error('写入失败')
  })
  const next = snapshot('未保存')
  await assert.rejects(queue.save(next), /写入失败/)
  await assert.rejects(queue.flush(), /写入失败/)
  await queue.save(next)
  assert.equal(attempts, 2)
  await queue.flush()
})

test('桌面连续切图按固定时间窗合并，关闭与移出照片不等待计时器', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const writes: string[] = []
  const queue = createSaveQueue(async (library) => {
    writes.push(library.projects[0].name)
  }, 150)
  const first = queue.save(snapshot('0'))
  await Promise.resolve()
  t.mock.timers.tick(149)
  for (let i = 1; i <= 60; i++) assert.equal(queue.save(snapshot(String(i))), first)
  assert.deepEqual(writes, [])
  t.mock.timers.tick(1)
  await first
  assert.deepEqual(writes, ['60'])
  const before = queue.save(snapshot('61'))
  await queue.remove(snapshot('62'))
  await before
  const last = queue.save(snapshot('63'))
  await queue.flush()
  await last
  assert.deepEqual(writes, ['60', '61', '62', '63'])
})
