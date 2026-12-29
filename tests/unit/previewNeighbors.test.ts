import { test } from 'node:test'
import assert from 'node:assert/strict'
import { blank, type Photo } from '../../src/core/model.ts'
import { developDefaults } from '../../src/engine/develop/settings.ts'
import { PhotoSources } from '../../src/app/photoSources.ts'
import { FullSizeJobs } from '../../src/engine/fullSize.ts'
import { setPrecisionEnabled } from '../../src/engine/precision/policy.ts'
import { canPreload, preloadNeighbors, previewCacheBudget, previewNeighbors, previewPrefix } from '../../src/app/previewNeighbors.ts'

test('普通工作图按预留后的余量比例增长，4 GiB 附近可稳定切换两张，节省模式仍受限', () => {
  const MiB = 1024 ** 2
  const budget = (availableGiB: number, compact = false, economy = false, ramGiB = 32) =>
    previewCacheBudget({ ramGiB, availableGiB }, compact, economy)
  assert.deepEqual(previewCacheBudget(undefined, false, false), { bytes: 36 * MiB, limit: 1 })
  assert.deepEqual(budget(3.2), { bytes: 36 * MiB, limit: 1 })
  assert.deepEqual(budget(NaN, true), { bytes: 16 * MiB, limit: 1 })
  assert.ok(budget(3.99).bytes > 2 * 24 * MiB)
  assert.ok(budget(4.01).bytes - budget(3.99).bytes < 2 * MiB)
  assert.ok(budget(7.01).bytes > budget(7).bytes)
  assert.deepEqual(budget(8, true, false, 16), { bytes: 480 * MiB, limit: 48 })
  assert.deepEqual(budget(24, true, true), { bytes: 48 * MiB, limit: 3 })
  assert.deepEqual(budget(24, true), { bytes: 512 * MiB, limit: 48 })
  assert.deepEqual(budget(24), { bytes: 1024 * MiB, limit: 64 })
})

test('重任务预留和后台限额主动收缩普通缓存，恢复只调整上限', async () => {
  const memory = { ramGiB: 16, availableGiB: 8 }
  const MiB = 1024 ** 2
  const budget = (working = 0, background = false) =>
    previewCacheBudget(memory, false, false, working * 1024 * MiB, background)
  assert.equal(budget(0, true).bytes, 128 * MiB)
  assert.equal(budget(4, true).bytes, Math.floor(budget(4).bytes / 3))
  assert.equal(budget(8).limit, 1)
  const cache = new PhotoSources<{ width: number; height: number }>(budget().bytes, budget().limit)
  const reads: string[] = []
  const visit = (key: string) => cache.focus(key, async () => {
    reads.push(key)
    return { width: 3072, height: 2048 }
  }, () => true)
  for (const key of ['a', 'b', 'c', 'd', 'e', 'f']) await visit(key)
  const last = await visit('g')
  const resize = ({ bytes, limit }: ReturnType<typeof budget>) => cache.resize(bytes, limit)
  resize(budget(0, true))
  assert.equal(cache.bytes, 120 * MiB)
  assert.ok(cache.peek('f'))
  assert.equal(cache.peek('g'), last)
  resize(budget(8))
  assert.equal(cache.bytes, 24 * MiB)
  resize(budget())
  assert.equal(cache.bytes, 24 * MiB)
  assert.equal(await visit('g'), last)
  assert.equal(reads.length, 7)
})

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
  const [scoped] = previewNeighbors(photos, view, 'c', 1, false, 'project')
  assert.equal(scoped.key, previewPrefix(next, 1, false, undefined, 'project') + '5')
  assert.notEqual(scoped.key, standard[0].key)
  assert.notEqual(standard[0].key, previewPrefix({ ...next, width: 6001 }, 1, false) + '5')
  const [large, small] = previewNeighbors(photos, view, 'c', 1, false, '', p => p.id === 'a' ? 3840 : 2048)
  assert.equal(large.key, previewPrefix(next, 1, false, undefined, '', 3840) + '5')
  assert.equal(large.bytes, 3840 * 2560 * 4)
  assert.equal(small.edge, 2048)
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
  assert.ok(canPreload({ ramGiB: 16, availableGiB: 3.9 }, square))
  assert.ok(!canPreload({ ramGiB: 16, availableGiB: 2 }, square))
  assert.ok(!canPreload({ ramGiB: 6, availableGiB: 5 }, square))
  photos[3].width++
  assert.deepEqual(previewNeighbors(photos, view, 'c', 1, false), [])
})

test('高精度邻片不重复预读 8 位图，效果不兼容或关闭自动精度才走普通路径', () => {
  const photos: Photo[] = ['png', 'selected', 'raw'].map(id => ({
    id, width: 3000, height: 2000, edit: blank(), thumb: '', name: id, exported: false,
  }))
  photos[0].precisionSource = 'png16'
  photos[2].raw = true
  photos[2].precisionSource = 'raw'
  const neighbors = () => previewNeighbors(photos, ['png', 'selected', 'raw'], 'selected', 0, false)
    .map(entry => entry.photo.id)
  assert.deepEqual(neighbors(), [])
  photos[2].edit.detail = { model: 'bicubic', strength: 0 }
  assert.deepEqual(neighbors(), ['raw'])
  setPrecisionEnabled(false)
  try {
    assert.deepEqual(neighbors(), ['raw', 'png'])
  } finally {
    setPrecisionEnabled(true)
  }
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
  for (const mode of ['pressure', 'no-room', 'hidden', 'preempted', 'ready']) {
    const reads: string[] = []
    let checks = 0, trimmed = 0, active = true
    await preloadNeighbors(
      neighbors,
      () => active,
      async () => {
        checks++
        if (mode === 'hidden') active = false
        return { ramGiB: 16, availableGiB: checks === 1 ? 5 : mode === 'pressure' ? 1.75 : mode === 'no-room' ? 2 : 5 }
      },
      async (entry) => {
        reads.push(entry.photo.id)
        return mode !== 'preempted'
      },
      () => { trimmed++ },
    )
    assert.equal(checks, mode === 'hidden' || mode === 'preempted' ? 1 : 2)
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
  await verify(1.5)
  assert.equal(cache.bytes, 24 * 1024 ** 2)
  assert.equal(probes, 2)
  assert.equal(await cache.get('current', () => assert.fail('不应重读当前图')), selected)
})
