import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { openLibrary } from '../../desktop/library.cjs'
import { exportReadAhead } from '../../src/features/export/readAhead.ts'
import type { OutputRequest } from '../../src/features/export/encodeOutput.ts'
import { blank, type Photo } from '../../src/core/model.ts'
import type { Memory } from '../../src/engine/analysisSize.ts'
import { fullSize } from '../../src/engine/fullSize.ts'
import { rasters } from '../../src/engine/rasterBudget.ts'

async function fixture(t: TestContext) {
  const dir = await fs.mkdtemp(join(await fs.realpath(tmpdir()), 'stride-export-'))
  const file = join(dir, 'photo.jpg'), raw = join(dir, 'other.nef')
  const lib = openLibrary(':memory:', { rawExtensions: ['nef'], decodeRaw: null })
  const started = Promise.withResolvers<void>()
  const closed = Promise.withResolvers<void>()
  const resume = Promise.withResolvers<void>()
  t.after(async () => {
    resume.resolve()
    await lib.close()
    await fs.rm(dir, { recursive: true, force: true })
  })
  await fs.writeFile(file, 'old')
  await fs.writeFile(raw, 'raw')
  const [photo, camera] = await lib.scan([file, raw])
  const copy = lib.copy(photo.id)
  const save = (ids: string[]) => lib.save({ active: 'p', projects: [{
    id: 'p', photos: ids.map(id => ({ id, thumb: 'data:image/png;base64,AA==' })),
  }] })
  save([photo.id, camera.id, copy])

  const read = fs.readFile, open = fs.open
  let calls = 0, chunks = 0, opened = 0
  t.mock.method(fs, 'readFile', (path: string, options: object) => {
    calls++
    return read(path, options)
  })
  t.mock.method(fs, 'open', async (path: string, mode: string) => {
    opened++
    const handle = await open(path, mode)
    return {
      stat: () => handle.stat(),
      async read(buffer: Buffer, offset: number, length: number, position: number) {
        if (++chunks === 1) {
          calls++
          started.resolve()
          await resume.promise
        }
        return handle.read(buffer, offset, Math.min(length, 1), position)
      },
      async close() { await handle.close(); closed.resolve() },
    }
  })
  const output = (id = photo.id) => lib.read(id, 0, false, false, new AbortController().signal, true)
  return { lib, file, id: photo.id, raw: camera.id, copy, save, output, calls: () => calls, opened: () => opened, chunks: () => chunks, started, resume, closed }
}

test('导出借用正在读取的原片，编辑单独读取，导出槽只消费一次', async t => {
  const { lib, id, output, calls, started, resume } = await fixture(t)
  lib.prepareExport(id, 64)
  await started.promise
  assert.equal(String(await lib.read(id)), 'old')
  const pending = output()
  await setImmediate()
  assert.equal(calls(), 2)
  resume.resolve()
  assert.equal(String(await pending), 'old')
  assert.equal(calls(), 2)
  assert.equal(String(await output()), 'old')
  assert.equal(calls(), 3)
})

for (const mode of ['原片替换', '预读失败', '取消预读']) {
  test(mode + '后按当前版本重新读取，不复用旧字节', async t => {
    const { lib, file, id, output, calls, chunks, started, resume, closed } = await fixture(t)
    lib.prepareExport(id, 64)
    await started.promise
    if (mode === '原片替换') await fs.writeFile(file, 'replacement')
    if (mode === '取消预读') lib.prepareExport(null, 0)
    if (mode === '预读失败') resume.reject(Error('transient read failure'))
    else resume.resolve()
    await closed.promise
    assert.equal(chunks(), mode === '原片替换' ? 3 : 1)
    assert.equal(String(await output()), mode === '原片替换' ? 'replacement' : 'old')
    assert.equal(calls(), 2)
  })
}

test('预读期间撤销副本后，保留的重做引用不能授权导出', async t => {
  const { lib, id, raw, copy, save, output, started, resume } = await fixture(t)
  lib.prepareExport(copy, 64)
  await started.promise
  save([id, raw])
  resume.resolve()
  await assert.rejects(output(copy), /未找到原片/)
})

test('试算和线性 RAW 导出不能使用已撤销的副本，重做落盘前仍可预览', async t => {
  const { lib, id, raw, copy, save, output } = await fixture(t)
  const camera = lib.copy(raw)
  assert.equal(lib.originalAvailable(camera, true), true)
  save([id, raw, copy, camera])
  const sources = [copy, camera].map(key => lib.original(key))
  save([id, raw])
  for (const [i, key] of [copy, camera].entries()) {
    // Redo can display the same file before SQLite records the restored row.
    // A matching file and revision alone must not authorize a cached export.
    assert.equal(lib.original(key), sources[i])
    assert.equal(lib.originalAvailable(key), true)
    assert.equal(lib.originalAvailable(key, true), false)
    await assert.rejects(output(key), /未找到原片/)
  }
  save([id, raw, copy, camera])
  for (const key of [copy, camera]) assert.equal(lib.originalAvailable(key, true), true)
  assert.equal(String(await output(copy)), 'old')
})

test('预读拒绝超出预算的原片、RAW、已删除的副本和未知 ID', async t => {
  const { lib, id, raw, copy, save, calls, opened, output, closed } = await fixture(t)
  save([id, raw])
  for (const target of [id, raw, copy, 'unknown']) {
    lib.prepareExport(target, target === id ? 2 : 64)
    assert.equal(opened(), 1)
    if (target === id) await closed.promise
    assert.equal(calls(), 0)
  }
  await assert.rejects(output(copy), /未找到原片/)
  await assert.rejects(output('unknown'), /未找到原片/)
})

test('已驻留的 JPEG 和 PNG 不预读也不占预算，移出缓存后可再预读', t => {
  const memory = { ramGiB: 16, availableGiB: 8 }
  const free = rasters.spare(memory)
  const requests: (string | null)[] = []
  const resident = new Set(['jpeg', 'png'])
  const ahead = exportReadAhead(async id => { requests.push(id) }, listener => {
    listener(memory, 0, false)
    return () => {}
  }, new AbortController().signal, photo => resident.has(photo.id) ? 'v1' : undefined)
  t.after(ahead.close)
  let scans = 0
  function prepare(id: string, precisionSource: Photo['precisionSource']) {
    const edit = blank()
    const photo = { id, precisionSource, width: 6000, height: 4000,
      edit: { ...edit, get values() { scans++; return edit.values } } } as Photo
    ahead.prepare({ photo, maxEdge: 0, format: 'image/jpeg', quality: 95 }, 1024 ** 2)
  }
  prepare('jpeg', 'srgb')
  prepare('png', 'png16')
  assert.deepEqual(requests, [])
  assert.equal(rasters.spare(memory), free)
  resident.delete('png')
  scans = 0
  prepare('png', 'png16')
  assert.equal(scans, 0)
  assert.deepEqual(requests, ['png'])
})

test('只预读一张，内存、前台任务及取消均可抢占，正式读取保留预算到接收完成', async t => {
  const job = new AbortController()
  let sample!: (memory: Memory | undefined, working: number, background: boolean) => void
  const requests: (string | null)[] = []
  const limits: number[] = []
  let stopped = false
  const ahead = exportReadAhead(async (id, limit) => {
    requests.push(id)
    limits.push(limit)
  }, listener => {
    sample = listener
    return () => { stopped = true }
  }, job.signal, () => undefined)
  t.after(() => { if (!stopped) ahead.close() })
  const memory = { ramGiB: 16, availableGiB: 8 }
  const free = rasters.spare(memory)
  const photo = { id: 'a', width: 6000, height: 4000, edit: {} } as Photo
  const next: OutputRequest = { photo, maxEdge: 0, format: 'image/png', quality: 100 }
  const start = () => ahead.prepare(next, 1024 ** 2)
  start()
  sample(memory, 0, true)
  start()
  sample({ ...memory, availableGiB: 2.5 }, 0, false)
  start()
  sample(memory, 0, false)
  ahead.prepare({ ...next, photo: { ...photo, raw: true } }, 1)
  ahead.prepare({ ...next, photo: { ...photo, edit: { develop: { neural: 10 } } } as Photo }, 1)
  await rasters.run(64 * 1024 ** 2, memory, undefined, async () => start())
  assert.deepEqual(requests, [])
  start()
  start()
  assert.ok(rasters.spare(memory) < free)
  // There is still room for one raster, but the optional budget has shrunk.
  sample({ ...memory, availableGiB: 3.25 }, 0, false)
  assert.deepEqual(requests, ['a'])
  sample({ ...memory, availableGiB: 3 }, 0, false)
  assert.deepEqual(requests, ['a', null])
  assert.ok(limits[0] > 0 && limits[0] <= 64 * 1024 ** 2 && limits[1] === 0)
  assert.equal(rasters.spare(memory), free)
  sample(memory, 0, false)
  start()
  await fullSize.run(undefined, async () => {
    assert.deepEqual(requests, ['a', null, 'a', null])
    start()
    assert.equal(requests.length, 4)
  })
  start()
  ahead.claim()
  await fullSize.run(undefined, async () => {
    assert.equal(requests.at(-1), 'a')
    assert.ok(rasters.spare(memory) < free)
  })
  ahead.consumed()
  assert.equal(rasters.spare(memory), free)
  start()
  job.abort()
  start()
  assert.deepEqual(requests.slice(4), ['a', 'a', null])
  assert.equal(rasters.spare(memory), free)
  ahead.close()
  assert.equal(stopped, true)
})
