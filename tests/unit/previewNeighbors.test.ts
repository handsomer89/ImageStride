import { test } from 'node:test'
import assert from 'node:assert/strict'
import { blank, type Photo } from '../../src/core/model.ts'
import { developDefaults } from '../../src/engine/develop/settings.ts'
import { PhotoSources } from '../../src/app/photoSources.ts'
import { FullSizeJobs } from '../../src/engine/fullSize.ts'
import { canPreload, preloadNeighbors, previewNeighbors, previewPrefix } from '../../src/app/previewNeighbors.ts'

test('按筛选排序后的相邻两张预取，识别 RAW 变体、方向、重读与分辨率', () => {
  const photos: Photo[] = ['a', 'b', 'c', 'd'].map((id) => ({
    id, width: 6000, height: 4000, edit: blank(), thumb: '', name: id, raw: true, exported: false,
  }))
  const next = photos[0]
  next.edit.develop = { ...developDefaults, fbdd: 2, recover: true }
  const view = ['d', 'c', 'a']
  const standard = previewNeighbors(photos, view, 'c', 1, false)
  assert.deepEqual(standard.map((v) => v.photo.id), ['a', 'd'])
  assert.equal(standard[0].bytes, 3072 * 2048 * 4)
  assert.equal(standard[0].key, previewPrefix(next, 1, false) + '5')
  const compact = previewNeighbors(photos, view, 'c', 1, true)
  assert.equal(compact.length, 1)
  assert.equal(compact[0].bytes, 2048 * 1365 * 4)
  assert.notEqual(compact[0].key, standard[0].key)
  assert.notEqual(standard[0].key, previewPrefix(next, 2, false) + '5')
  next.edit.mirror = true
  assert.notEqual(standard[0].key, previewPrefix(next, 1, false) + '5')
  assert.deepEqual(previewNeighbors(photos, view, 'b', 1, false), [])
  next.width = 12008
  next.height = 8008
  photos[3].width = 8000
  photos[3].height = 6000
  assert.deepEqual(previewNeighbors(photos, view, 'c', 1, true), [])
  assert.deepEqual(previewNeighbors(photos, view, 'c', 1, false), [])
  photos[3].width = photos[3].height = 5000
  const [square] = previewNeighbors(photos, view, 'c', 1, false)
  assert.equal(square.photo.id, 'd')
  assert.ok(canPreload({ ramGiB: 16, availableGiB: 5 }, square))
  assert.ok(!canPreload({ ramGiB: 16, availableGiB: 4.1 }, square))
  assert.ok(!canPreload({ ramGiB: 6, availableGiB: 5 }, square))
  photos[3].width++
  assert.deepEqual(previewNeighbors(photos, view, 'c', 1, false), [])
})

test('邻片只借用已完成的 RAW 缓存，自动高清和前台整图操作优先并可中断预载', async () => {
  const queue = new FullSizeJobs()
  const idle = new AbortController()
  assert.ok(queue.prefetch(idle))
  assert.ok(queue.speculative(idle.signal))
  assert.ok(!queue.automatic(idle.signal))
  assert.ok(!queue.prefetch(new AbortController()))
  const detail = new AbortController()
  assert.ok(queue.reserve(detail))
  assert.ok(idle.signal.aborted)
  assert.ok(queue.speculative(detail.signal))
  assert.ok(!queue.prefetch(new AbortController()))
  detail.abort()
  const next = new AbortController()
  assert.ok(queue.prefetch(next))
  await queue.run(undefined, async () => {
    assert.ok(next.signal.aborted)
    assert.ok(!queue.speculative(next.signal))
    assert.ok(!queue.prefetch(new AbortController()))
  })
  assert.ok(!queue.prefetch(next))
  assert.ok(queue.prefetch(new AbortController()))
})

test('逐张重新检查可用内存，切换焦点或整图任务中止后不启动下一张', async () => {
  const photos = ['a', 'b', 'c'].map((id) => ({
    id, width: 4000, height: 6000, edit: blank(), thumb: '', name: id, exported: false,
  }))
  const neighbors = previewNeighbors(photos, ['a', 'b', 'c'], 'b', 0, false)
  for (const mode of ['pressure', 'hidden', 'preempted', 'ready']) {
    const reads: string[] = []
    let checks = 0, trimmed = 0, active = true
    await preloadNeighbors(
      neighbors,
      () => active,
      async () => {
        checks++
        if (mode === 'hidden') active = false
        return { ramGiB: 16, availableGiB: mode === 'pressure' && checks > 1 ? 4.1 : 5 }
      },
      async (entry) => {
        reads.push(entry.photo.id)
        return mode !== 'preempted'
      },
      () => { trimmed++ },
    )
    assert.equal(checks, mode === 'pressure' || mode === 'ready' ? 2 : 1)
    assert.equal(trimmed, mode === 'pressure' ? 1 : 0)
    assert.deepEqual(reads, mode === 'ready' ? ['c', 'a'] : mode === 'hidden' ? [] : ['c'])
  }
})

test('筛选后没有相邻候选或候选均已探测，低内存仍回收邻片并保留当前画面', async () => {
  const frame = { width: 3072, height: 2048 }
  const cache = new PhotoSources<typeof frame>(112 * 1024 ** 2)
  const selected = await cache.focus('current', async () => frame, () => true)
  await cache.get('previous', async () => ({ ...frame }))
  await cache.get('next', async () => ({ ...frame }))
  let probes = 0
  const verify = (availableGiB: number) => preloadNeighbors(
    [],
    () => true,
    async () => { probes++; return { ramGiB: 16, availableGiB } },
    () => assert.fail('空队列不应读取原片'),
    () => cache.trim(),
  )
  await verify(8)
  assert.equal(cache.bytes, 72 * 1024 ** 2)
  await verify(3)
  assert.equal(cache.bytes, 24 * 1024 ** 2)
  assert.equal(probes, 2)
  assert.equal(await cache.get('current', () => assert.fail('不应重读当前图')), selected)
})
