import assert from 'node:assert/strict'
import { test } from 'node:test'
import { blank } from '../../src/core/model.ts'
import { renderCpu } from '../../src/engine/precision/cpu.ts'
import { fromRawFrame, type RawLinearFrame } from '../../src/engine/precision/surface.ts'
import { previewInput } from '../../src/engine/precision/previewInput.ts'
import { recentRawBudget, RecentRaw } from '../../src/engine/precision/recent.ts'
import { observePreviewPressure, previewHeadroom, reservePreviewMemory } from '../../src/engine/previewMemory.ts'
import { FullSizeJobs } from '../../src/engine/fullSize.ts'

const MiB = 1024 ** 2
test('RAW 按可用内存与档位控制闲置总量，低内存和明确节省时关闭', () => {
  const budget = (free: number, ram = 32, compact = false, auto = true) =>
    recentRawBudget({ ramGiB: ram, availableGiB: free }, compact, auto)
  const off = { bytes: 0, count: 0, sensorBytes: 0 }
  assert.deepEqual(recentRawBudget(undefined, false, true), off)
  assert.deepEqual(budget(3.1), off)
  assert.deepEqual(budget(5, 5), off)
  assert.deepEqual(budget(14, 32, true, false), off)
  assert.ok(budget(3.9, 16, true).bytes > 0)
  assert.ok(budget(4.1).bytes > budget(4).bytes && budget(4).bytes > budget(3.9).bytes)
  assert.ok(budget(4, 16, true).bytes > budget(4, 32).bytes)
  assert.ok(budget(8, 16, true).bytes > 2048 * MiB)
  const roomy = budget(15)
  assert.ok(roomy.bytes > 5 * 1024 * MiB && roomy.bytes < 6 * 1024 * MiB)
  assert.ok(roomy.count > budget(8, 16, true).count)
  assert.equal(budget(28).bytes, 8192 * MiB)
  assert.equal(budget(48, 64).bytes, 16384 * MiB)
  const host = { ramGiB: 32, availableGiB: 15 }
  const busy = recentRawBudget(host, false, true, 3 * 1024 * MiB)
  assert.ok(busy.bytes < roomy.bytes && busy.sensorBytes < roomy.sensorBytes)
  assert.deepEqual(recentRawBudget(host, false, true, 0, true),
    { bytes: 256 * MiB, count: 8, sensorBytes: 0 })
  assert.equal(previewHeadroom({ ...host, availableGiB: NaN }), 0)
  assert.equal(previewHeadroom(host, Infinity), 0)
  assert.equal(previewHeadroom(host, 16 * 1024 * MiB), 0)
})

test('重任务开始前立即让出缓存预算，嵌套、失败和重复释放不影响后续任务', async () => {
  const sizes: number[] = []
  const stop = observePreviewPressure((bytes, background) => {
    assert.equal(background, false)
    sizes.push(bytes)
  })
  const jobs = new FullSizeJobs()
  const release = reservePreviewMemory(250)
  await assert.rejects(jobs.run(undefined, async () => {
    assert.equal(sizes.at(-1), 750)
    release()
    release()
    assert.equal(sizes.at(-1), 500)
    throw Error('cancel')
  }, 500), /cancel/)
  const idle = new AbortController()
  assert.ok(jobs.reserve(idle))
  await jobs.run(idle.signal, async () => {}, 1024)
  idle.abort()
  stop()
  assert.deepEqual(sizes, [0, 250, 750, 500, 0])
})

const frame = (id: string, bytes = 0) => ({ id, source: bytes ? { data: new ArrayBuffer(bytes) } : undefined })

test('旧显示图不能挤掉最新可容纳的完整底片，内存紧张时再逐级让出，恢复不回填', () => {
  const cache = new RecentRaw<ReturnType<typeof frame>>(() => {})
  const budget = { bytes: 400, count: 12, sensorBytes: 300 }
  cache.resize(budget)
  for (let i = 0; i < 7; i++) cache.store(String(i), frame(String(i), 100), 50)
  assert.equal(cache.bytes, 400)
  assert.equal(cache.peek('0'), undefined)
  assert.equal(cache.peek('5')?.source?.data.byteLength, 100)
  assert.equal(cache.peek('6')?.source?.data.byteLength, 100)
  cache.resize({ ...budget, bytes: 149 })
  assert.equal(cache.bytes, 100)
  assert.equal(cache.peek('6')?.source, undefined)
  cache.resize(budget)
  assert.equal(cache.bytes, 100)
  cache.clear()
  cache.store('small', frame('small', 70), 50)
  cache.store('large', frame('large', 100), 120)
  cache.resize({ ...budget, bytes: 200 })
  assert.equal(cache.peek('large')?.id, 'large')
  assert.equal(cache.peek('large')?.source, undefined)
  cache.clear()
})

test('最近 RAW 交接不会挤掉刚要切回的照片，按字节和张数淘汰，释放恰好一次', () => {
  const disposed: string[] = []
  const cache = new RecentRaw<ReturnType<typeof frame>>(item => disposed.push(item.id))
  cache.resize({ bytes: 135, count: 1, sensorBytes: 100 })
  cache.store('A', frame('a'), 128)
  cache.select('A')
  cache.store('B', frame('b'), 128)
  assert.equal(cache.take('A')?.id, 'a')
  assert.equal(cache.bytes, 128)
  assert.deepEqual(disposed, [])
  cache.select('C')
  cache.store('A', frame('a2'), 128)
  cache.store('C', frame('oversize'), 136)
  assert.deepEqual(disposed, ['b', 'oversize'])
  cache.resize({ bytes: 300, count: 2, sensorBytes: 100 })
  cache.store('D', frame('d'), 110)
  cache.store('E', frame('e'), 130)
  assert.equal(cache.bytes, 240)
  cache.resize({ bytes: 130, count: 2, sensorBytes: 0 })
  assert.equal(cache.bytes, 130)
  cache.resize({ bytes: 0, count: 0, sensorBytes: 0 })
  cache.clear()
  assert.equal(cache.bytes, 0)
  assert.deepEqual(disposed, ['b', 'oversize', 'a2', 'd', 'e'])
})

test('预览优先于线性底片，先回收较早的 RAW，余量恢复时不主动重解码', () => {
  const cache = new RecentRaw<ReturnType<typeof frame>>(() => assert.fail('工作图仍应保留'))
  cache.resize({ bytes: 400, count: 3, sensorBytes: 100 })
  cache.store('A', frame('a', 100), 50)
  cache.store('B', frame('b', 100), 60)
  assert.equal(cache.bytes, 210)
  assert.deepEqual(cache.take('A'), frame('a'))
  assert.equal(cache.take('B')?.source?.data.byteLength, 100)
  cache.store('C', frame('c', 100), 50)
  cache.resize({ bytes: 120, count: 2, sensorBytes: 100 })
  assert.equal(cache.bytes, 50)
  cache.resize({ bytes: 400, count: 3, sensorBytes: 200 })
  assert.deepEqual(cache.take('C'), frame('c'))
  cache.store('D', frame('d', 90), 45)
  cache.store('E', frame('e', 95), 55)
  cache.store('F', frame('f', 85), 50)
  assert.equal(cache.bytes, 330)
  cache.resize({ bytes: 400, count: 3, sensorBytes: 0 })
  assert.equal(cache.bytes, 150)
  for (const key of ['D', 'E', 'F']) assert.deepEqual(cache.take(key), frame(key.toLowerCase()))
})

test('导出借用最近的 RAW 只保留显示图计费，切回或内存收紧后不回填旧底片', () => {
  const cache = new RecentRaw<ReturnType<typeof frame>>(() => {})
  const budget = { bytes: 200, count: 2, sensorBytes: 100 }
  cache.resize(budget)
  cache.store('A', frame('a', 100), 50)
  const first = cache.borrow('A')!
  const moved = structuredClone(first.source, { transfer: [first.source.data] })
  assert.equal(cache.bytes, 50)
  assert.equal(cache.borrow('A'), undefined)
  first.restore(moved)
  assert.equal(cache.bytes, 150)
  const second = cache.borrow('A')!
  assert.deepEqual(cache.take('A'), frame('a'))
  cache.store('A', frame('new', 100), 50)
  second.restore(second.source)
  assert.notEqual(cache.peek('A')?.source, second.source)
  const last = cache.borrow('A')!
  cache.resize({ ...budget, sensorBytes: 0 })
  cache.resize(budget)
  last.restore(last.source)
  assert.equal(cache.bytes, 50)
  assert.deepEqual(cache.take('A'), frame('new'))
})

test('适屏借出时切图，归还只进入同一缓存，替换与压力回收不可复活旧底片', () => {
  const budget = { bytes: 200, count: 2, sensorBytes: 100 }
  const sensor = frame('A', 100).source!
  const ticket = () => ({ bytes: 100, restore(_frame?: typeof sensor) { assert.fail() } })
  const cache = new RecentRaw<{ source?: typeof sensor; returning?: ReturnType<typeof ticket> }>(() => {})
  cache.resize(budget)
  const first = ticket()
  cache.store('A', { returning: first }, 50)
  assert.equal(cache.bytes, 150)
  first.restore(sensor)
  assert.equal(cache.take('A')?.source, sensor)
  const replaced = ticket(), current = ticket()
  cache.store('A', { returning: replaced }, 50)
  cache.store('A', { returning: current }, 50)
  replaced.restore(sensor)
  assert.equal(cache.peek('A')?.source, undefined)
  cache.resize({ ...budget, sensorBytes: 0 })
  cache.resize(budget)
  current.restore(sensor)
  assert.equal(cache.bytes, 50)
  assert.equal(cache.take('A')?.source, undefined)
})

test('高清逐像素窗口与完整 RGB16 显影一致，转移与取消不分离驻留底片', async () => {
  const width = 101, height = 73
  const raw: RawLinearFrame = {
    width, height, stride: width * 6, channels: 3, format: 'rgb16', byteOrder: 'le',
    colorSpace: 'linear-srgb', orientation: 1, blackLevel: 0, whiteLevel: 65535, transfer: 'linear',
    variant: { decoder: 'libraw-native', version: '0.22.3-Release', fbdd: 0, recover: false },
    data: new ArrayBuffer(width * height * 6),
  }
  const pixels = new Uint16Array(raw.data)
  for (let i = 0; i < pixels.length; i++) pixels[i] = (i * 797) % 65536
  const signal = new AbortController().signal
  const edit = blank()
  Object.assign(edit.values, { exposure: 0.35, temp: -7, contrast: 10, shadows: 25, vibrance: 12 })
  const full = renderCpu(fromRawFrame(raw), edit, 0)
  for (const area of [{ x: 0, y: 0, w: 53, h: 39 }, { x: 39, y: 47, w: 62, h: 26 }]) {
    const { x, y, w, h } = area
    const patch = await previewInput(raw, signal, area)
    assert.equal(patch.data.byteLength, w * h * 6)
    const moved = structuredClone(patch, { transfer: [patch.data] })
    const result = renderCpu(fromRawFrame(moved), edit, 0)
    for (let row = 0; row < h; row++) {
      const start = 3 * ((y + row) * width + x)
      assert.deepEqual(result.data.subarray(row * w * 3, (row + 1) * w * 3), full.data.subarray(start, start + w * 3))
    }
  }
  const copy = await previewInput(raw, signal)
  assert.notEqual(copy.data, raw.data)
  assert.deepEqual(copy.data, raw.data)
  structuredClone(copy, { transfer: [copy.data] })
  await assert.rejects(previewInput(raw, AbortSignal.abort()), { name: 'AbortError' })
  await assert.rejects(previewInput(raw, signal, { x: 100, y: 0, w: 2, h: 1 }))
  assert.equal(raw.data.byteLength, width * height * 6)
})
