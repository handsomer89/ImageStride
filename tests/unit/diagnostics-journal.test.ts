import assert from 'node:assert/strict'
import { link, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, unlink, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'

const require = createRequire(import.meta.url)
const { createJournal, capacity, interval, verbosePeriod } = require('../../desktop/diagnostics/journal.cjs')
const { logStore, fileLimit } = require('../../desktop/diagnostics/storage.cjs')

async function fixture(t: TestContext, limit?: number) {
  const dir = await mkdtemp(join(tmpdir(), 'stride-journal-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const root = join(dir, 'diagnostics')
  return { dir, root, file: (n = 0) => join(root, 'events-' + n + '.jsonl'), storage: logStore(dir, limit) }
}

const rows = (lines: string[]) => lines.map((line) => JSON.parse(line))
const names = (lines: string[]) => rows(lines).map((row) => row.event)
const line = (at: number) => JSON.stringify({ at, event: 'app.ready', level: 'info', repeat: 1 }) + '\n'

// Hold a real append in flight while records, clear or shutdown arrive.
function pauseWrite(t: TestContext, storage: ReturnType<typeof logStore>) {
  const started = Promise.withResolvers<void>()
  const gate = Promise.withResolvers<void>()
  const append = storage.append
  t.mock.method(storage, 'append', async (text: string) => {
    started.resolve()
    await gate.promise
    return append(text)
  }, { times: 1 })
  return { started: started.promise, gate }
}

test('首批延迟 5 秒，500 次同类事件只在 60 秒后合写一次，查看和空闲不刷盘', async (t) => {
  const { root, file, storage } = await fixture(t)
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_800_000 })
  const journal = createJournal({ storage })
  assert.equal(interval, 60_000)
  journal.record('app.start')
  journal.record('app.ready')
  t.mock.timers.tick(4999)
  // snapshot queues behind any timed write but does not force one itself.
  assert.deepEqual(names(await journal.snapshot()), ['app.start', 'app.ready'])
  await assert.rejects(stat(root), { code: 'ENOENT' })
  t.mock.timers.tick(1)
  await journal.snapshot()
  assert.equal(journal.stats().writes, 1)
  for (let i = 1; i <= 500; i++) journal.record('import.done', { count: i, failed: i % 3, ms: 501 - i })
  t.mock.timers.tick(interval - 1)
  assert.deepEqual(await journal.snapshot(0), [])
  const recent = rows(await journal.snapshot(2))
  assert.deepEqual(recent.map((row) => row.event), ['app.ready', 'import.done'])
  assert.equal(recent[1].repeat, 500)
  assert.equal(recent[1].ms, 500)
  assert.equal(recent[1].count, 125250)
  assert.equal(recent[1].failed, 501)
  assert.equal(journal.stats().writes, 1)
  t.mock.timers.tick(1)
  assert.deepEqual(rows(await journal.snapshot(2)), recent)
  t.mock.timers.tick(10 * interval)
  assert.deepEqual(await journal.snapshot(), (await storage.read()).lines)
  assert.deepEqual(journal.stats(), {
    accepted: 3, coalesced: 499, dropped: 0, queued: 0, writes: 2, bytes: (await stat(file())).size,
  })
})

test('按后端、错误码和分钟区分事件，首次耗时缺失时仍保留最长耗时且能重新读回', async (t) => {
  const { storage } = await fixture(t)
  let now = interval - 1
  const journal = createJournal({ storage, now: () => now })
  journal.record('import.done', { count: 2 })
  journal.record('import.done', { count: 8, ms: 311 })
  journal.record('import.done', { count: 1, ms: 100 })
  journal.record('raw.done', { backend: 'libraw-native', megapixels: 24 })
  journal.record('raw.done', { backend: 'libraw-wasm', megapixels: 24 })
  journal.record('raw.done', { backend: 'libraw-wasm', megapixels: 48 })
  journal.record('raw.failed', { code: 'EIO' })
  journal.record('raw.failed', { code: 'ENOENT' })
  now++
  journal.record('raw.failed', { code: 'ENOENT' })
  const pending = await journal.snapshot()
  const events = rows(pending)
  assert.deepEqual(events.map((row) => row.repeat), [3, 1, 2, 1, 1, 1])
  assert.equal(events[0].ms, 311)
  assert.equal(events[0].count, 11)
  assert.equal(events[2].megapixels, 48)
  await journal.flush()
  assert.deepEqual(await storage.read(), { lines: pending, incomplete: false })
})

test('每分钟普通、警告与错误、崩溃分别限额，重复聚合与退出不占新名额', async (t) => {
  const { storage } = await fixture(t)
  let now = interval
  const journal = createJournal({ storage, now: () => now })
  for (let i = 0; i < 49; i++) journal.record('raw.done', { version: '1.0.' + i })
  for (let i = 0; i < 25; i++) journal.record(i % 2 ? 'preview.limited' : 'raw.failed', { exitCode: i })
  for (let i = 0; i < 9; i++) journal.record('raw.crash', { exitCode: i })
  journal.record('raw.done', { version: '1.0.0' })
  const batch = rows(await journal.snapshot())
  assert.equal(batch[0].repeat, 2)
  assert.deepEqual(['info', 'warn', 'error', 'fatal'].map((level) =>
    batch.filter((row) => row.level === level).length), [48, 12, 12, 8])
  assert.equal(journal.stats().dropped, 3)
  now += interval
  journal.record('raw.failed')
  journal.record('raw.crash')
  for (let i = 0; i < 48; i++) journal.record('raw.done', { version: '1.1.' + i })
  await Promise.all([journal.close(), journal.close()])
  journal.record('app.ready')
  const saved = names((await storage.read()).lines)
  assert.equal(saved.length, batch.length + 2 + 48 + 1)
  assert.equal(saved.at(-1), 'app.exit')
  assert.equal(journal.stats().queued, 0)
  assert.equal(journal.stats().dropped, 3)
})

test('严重故障异步保存已有记录，五秒内不反复写盘，退出再尽力补写', async (t) => {
  const { storage } = await fixture(t)
  let now = 0
  const journal = createJournal({ storage, now: () => now })
  journal.record('app.start')
  journal.record('renderer.crash')
  await journal.snapshot()
  assert.deepEqual(names((await storage.read()).lines), ['app.start', 'renderer.crash'])
  now = 4999
  journal.record('gpu.crash')
  await journal.snapshot()
  assert.equal(journal.stats().writes, 1)
  now++
  journal.record('main.crash')
  await journal.snapshot()
  assert.equal(journal.stats().writes, 2)
  assert.equal(journal.stats().queued, 0)
  journal.record('app.failed')
  await journal.close()
  assert.deepEqual(names((await storage.read(4)).lines), ['gpu.crash', 'main.crash', 'app.failed', 'app.exit'])
})

test('详细模式只影响后续事件，按两秒聚合、每分钟限 160 条，关闭、到期和重启都恢复默认', async (t) => {
  const { storage } = await fixture(t)
  let now = interval
  const journal = createJournal({ storage, now: () => now })
  assert.equal(verbosePeriod, 15 * 60_000)
  journal.record('import.start')
  assert.equal(journal.stats().queued, 0)
  journal.verbose(true)
  const until = now + verbosePeriod
  assert.equal(journal.status().verboseUntil, until)
  journal.record('import.start')
  now += 1999
  journal.record('import.start')
  now++
  journal.record('import.start')
  assert.deepEqual(rows(await journal.snapshot()).map((row) => row.repeat), [1, 2, 1])
  for (let i = 0; i < 158; i++) journal.record('project.loaded', { version: '2.0.' + i })
  assert.equal(journal.stats().queued, 160)
  assert.equal(journal.stats().dropped, 1)
  now = until - 1
  journal.record('export.start')
  now++
  journal.record('project.loaded')
  assert.equal(journal.status().verboseUntil, 0)
  assert.deepEqual(names(await journal.snapshot(1)), ['export.start'])
  journal.verbose(true)
  journal.verbose(false)
  journal.record('import.start')
  assert.deepEqual(names(await journal.snapshot(1)), ['diagnostics.disabled'])
  journal.verbose(true)
  await journal.close()
  assert.equal(createJournal({ storage }).status().verboseUntil, 0)
})

test('写入中磁盘满后按原顺序合并新旧队列，只保留最近 256 条并可重试', async (t) => {
  const { storage } = await fixture(t)
  let now = 0
  const journal = createJournal({ storage, now: () => now })
  assert.equal(capacity, 256)
  const add = (i: number) => {
    now = Math.floor(i / 40) * interval
    journal.record('raw.done', { version: '1.0.' + i })
  }
  const { started, gate } = pauseWrite(t, storage)
  for (let i = 0; i < 270; i++) add(i)
  assert.equal(journal.stats().queued, capacity)
  assert.equal(journal.stats().dropped, 14)
  const writing = journal.flush()
  await started
  for (let i = 270; i < 310; i++) add(i)
  assert.equal(journal.stats().queued, 40)
  gate.reject(Object.assign(new Error('disk full'), { code: 'ENOSPC' }))
  await writing
  assert.equal(journal.status().degraded, true)
  assert.deepEqual(journal.stats(), { accepted: 310, coalesced: 0, dropped: 54, queued: capacity, writes: 0, bytes: 0 })
  add(309)
  const pending = rows(await journal.snapshot())
  assert.equal(pending.at(-1).repeat, 2)
  assert.deepEqual(pending.map((row) => row.version), Array.from({ length: capacity }, (_, i) => '1.0.' + (i + 54)))
  await journal.flush()
  assert.deepEqual(rows((await storage.read()).lines), pending)
  assert.equal(journal.stats().queued, 0)
  assert.equal(journal.stats().writes, 1)
  assert.equal(journal.status().degraded, false)
})

test('目录不可用时保留内存记录，空闲不反复重试，清理可报告失败，退出失败也不抛错', async (t) => {
  const { root, storage } = await fixture(t)
  await writeFile(root, 'untouched')
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const append = t.mock.method(storage, 'append')
  const journal = createJournal({ storage })
  journal.record('app.ready')
  await journal.flush()
  t.mock.timers.tick(10 * interval)
  assert.deepEqual(names(await journal.snapshot()), ['app.ready'])
  assert.equal(append.mock.callCount(), 1)
  assert.equal(journal.status().degraded, true)
  assert.equal(await journal.clear(), false)
  journal.record('app.failed')
  await journal.close()
  assert.deepEqual(names(await journal.snapshot()), ['app.failed', 'app.exit'])
  assert.equal(await readFile(root, 'utf8'), 'untouched')
  await unlink(root)
  await journal.close()
  assert.deepEqual(names((await storage.read()).lines), ['app.failed', 'app.exit'])
  assert.equal(journal.status().degraded, false)
})

test('排队但尚未执行的旧写入不能吃掉清理之后的新事件', async (t) => {
  const { storage } = await fixture(t)
  const journal = createJournal({ storage })
  journal.record('app.ready')
  const flushing = journal.flush()
  const clearing = journal.clear()
  journal.record('project.save.failed', { code: 'EIO' })
  await flushing
  assert.equal(await clearing, true)
  assert.deepEqual(names(await journal.snapshot()), ['project.save.failed'])
  await journal.flush()
  assert.deepEqual(names((await storage.read()).lines), ['project.save.failed'])
})

for (const failure of [false, true]) {
  test('清理等待进行中的写入' + (failure ? '失败' : '完成') + '，旧事件不会复活且新记录保留', async (t) => {
    const { storage } = await fixture(t)
    const { started, gate } = pauseWrite(t, storage)
    const journal = createJournal({ storage })
    journal.record('app.ready')
    const flushing = journal.flush()
    await started
    journal.record('raw.failed')
    const clearing = journal.clear()
    journal.record('export.done')
    if (failure) gate.reject(new Error('EIO'))
    else gate.resolve()
    await flushing
    assert.equal(await clearing, true)
    assert.equal(journal.status().degraded, false)
    assert.deepEqual(names(await journal.snapshot()), ['export.done'])
    await journal.flush()
    assert.deepEqual(names((await storage.read()).lines), ['export.done'])
  })
}

test('实盘刚好写满后才轮转，四个文件按时间保留最新记录，清理不动其他文件', async (t) => {
  assert.equal(fileLimit, 1024 ** 2)
  const limit = Buffer.byteLength(line(10)) * 2
  const { root, storage, file } = await fixture(t, limit)
  assert.deepEqual(await storage.read(), { lines: [], incomplete: false })
  await storage.clear()
  await assert.rejects(storage.append(line(10).repeat(3)))
  await assert.rejects(stat(root), { code: 'ENOENT' })
  for (let i = 10; i < 20; i++) {
    assert.equal(await storage.append(line(i)), limit / 2)
    if (i === 11) await assert.rejects(stat(file(1)), { code: 'ENOENT' })
  }
  assert.equal((await readdir(root)).length, 4)
  for (let i = 0; i < 4; i++) {
    assert.equal((await stat(file(i))).size, limit)
    assert.equal(await readFile(file(i), 'utf8'), line(18 - i * 2) + line(19 - i * 2))
  }
  const lines = Array.from({ length: 8 }, (_, i) => line(12 + i).trimEnd())
  assert.deepEqual(await storage.read(), { lines, incomplete: false })
  assert.deepEqual(await storage.read(3), { lines: lines.slice(-3), incomplete: false })
  assert.deepEqual(await storage.read(0), { lines: [], incomplete: false })
  await writeFile(file(4), 'other')
  await storage.clear()
  assert.deepEqual(await readdir(root), ['events-4.jsonl'])
  assert.equal(await readFile(file(4), 'utf8'), 'other')
})

test('损坏行和超大文件不阻断其余记录，标记不完整并允许清理后恢复', async (t) => {
  const { root, file, storage } = await fixture(t, 256)
  await mkdir(root)
  await writeFile(file(0), 'x'.repeat(257))
  await writeFile(file(1), line(3) + 'broken\n' + line(4))
  await writeFile(file(2), line(2))
  const journal = createJournal({ storage })
  journal.record('app.ready')
  await journal.flush()
  assert.equal(journal.stats().queued, 1)
  assert.equal((await stat(file())).size, 257)
  assert.equal((await storage.read()).incomplete, true)
  assert.deepEqual(rows(await journal.snapshot()).slice(0, -1).map((row) => row.at), [2, 3, 4])
  assert.equal(journal.status().degraded, true)
  assert.equal(await journal.clear(), true)
  assert.deepEqual(await journal.snapshot(), [])
  assert.equal(journal.status().degraded, false)
  await journal.close()
  assert.deepEqual(names((await storage.read()).lines), ['app.exit'])
})

test('日志目录为符号链接或 Windows 联接时，读、写、清理都不得接触外部目录', async (t) => {
  const { root, dir, storage } = await fixture(t)
  const outside = join(dir, 'outside')
  await mkdir(outside)
  const target = join(outside, 'events-0.jsonl')
  await writeFile(target, line(1))
  await symlink(outside, root, process.platform === 'win32' ? 'junction' : 'dir')
  await assert.rejects(storage.read())
  await assert.rejects(storage.append(line(2)))
  await assert.rejects(storage.clear())
  assert.deepEqual(await readdir(outside), ['events-0.jsonl'])
  assert.equal(await readFile(target, 'utf8'), line(1))
})

for (const hard of [true, false]) {
  test('拒绝日志文件' + (hard ? '硬链接' : '符号链接') + '，清理时仍移除其余普通日志', async (t) => {
    const { root, dir, file, storage } = await fixture(t)
    const outside = join(dir, 'outside')
    await mkdir(root)
    await writeFile(outside, line(1))
    await writeFile(file(1), line(2))
    if (hard) await link(outside, file())
    else {
      try {
        await symlink(outside, file(), 'file')
      } catch (error) {
        if (process.platform === 'win32' && (error as NodeJS.ErrnoException).code === 'EPERM')
          return t.skip('当前 Windows 用户无创建文件符号链接的权限')
        throw error
      }
    }
    assert.deepEqual(await storage.read(), { lines: [line(2).trimEnd()], incomplete: true })
    await assert.rejects(storage.append(line(3)))
    await assert.rejects(storage.clear())
    assert.deepEqual(await readdir(root), ['events-0.jsonl'])
    assert.equal(await readFile(outside, 'utf8'), line(1))
  })
}

test('上次断电留下半行时补换行，保留前后有效事件，补写字节计入轮转上限', async (t) => {
  const partial = line(2).slice(0, 13)
  const interrupted = line(1) + partial
  const limit = Buffer.byteLength(interrupted + line(3))
  const { dir, root, file } = await fixture(t)
  await mkdir(root)
  for (const room of [1, 0]) {
    const storage = logStore(dir, limit + room)
    await writeFile(file(), interrupted)
    assert.equal(await storage.append(line(3)), Buffer.byteLength(line(3)) + room)
    if (room) {
      assert.equal(await readFile(file(), 'utf8'), interrupted + '\n' + line(3))
      assert.equal((await stat(file())).size, limit + room)
    } else {
      assert.equal(await readFile(file(1), 'utf8'), interrupted)
      assert.equal(await readFile(file(), 'utf8'), line(3))
    }
    assert.deepEqual(await storage.read(), { lines: [line(1).trimEnd(), line(3).trimEnd()], incomplete: true })
    await storage.clear()
  }
})
