import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { mkdtemp, mkdir, readFile, writeFile, rename, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openLibrary } from '../../desktop/library.cjs'
import { cameraSummary } from '../../desktop/raw/camera.cjs'
import { decodeRaw, rawExtensions } from '../../desktop/raw.cjs'
import { pngVariant } from '../../desktop/raw/variant.cjs'
import { makeDng } from '../fixtures/dng.mjs'
import { chooseOriginal } from '../fixtures/relocation.ts'

test('只传递拍摄参数，忽略定位、时间、作者、序列号和不可信的异常值', () => {
  let privateRead = false
  function privateField() {
    privateRead = true
    throw Error('不应请求这些字段')
  }
  const info = cameraSummary({
    getIParams: () => ({
      make: ' Canon ',
      model: 'EOS\u0000junk',
      colors: 3,
      filters: 1263225675,
      get xmpdata() {
        return privateField()
      },
      software: 'editor',
    }),
    getImgOther: () => ({
      iso_speed: 3199.9999,
      shutter: 0.05000000074505806,
      aperture: 1.2000000476837158,
      focal_len: 50,
      get artist() {
        return privateField()
      },
      get parsed_gps() {
        return privateField()
      },
      timestamp: 123n,
      serial: '123',
    }),
    getLensInfo: privateField,
  })
  assert.equal(privateRead, false)
  assert.deepEqual(info, {
    make: 'Canon',
    model: 'EOS',
    iso: 3200,
    shutter: 0.05,
    aperture: 1.2,
    focalLength: 50,
  })
  assert.deepEqual(
    cameraSummary({
      getIParams: () => ({ make: 'UNKNOWN', model: 'x'.repeat(155), filters: 9, colors: 3 }),
      getImgOther: () => ({ iso_speed: 0, shutter: Infinity, aperture: -1, focal_len: NaN }),
    }),
    undefined,
  )
  assert.equal(cameraSummary({}), undefined)
  assert.deepEqual(cameraSummary({ getImgOther: () => ({ shutter: 0.000125 }) }), { shutter: 0.000125 })
})

async function folder(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'stride-raw-info-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}

const thumbnail = 'data:image/png;base64,AA=='
const project = (photos: unknown[]) => ({ projects: [{ id: 'p', photos }], active: 'p' })

test('真实 LibRaw 只解码一次，原图和虚拟副本共享方向、元数据和像素', async (t) => {
  const dir = await folder(t)
  const file = join(dir, 'portrait.dng')
  const bytes = makeDng(6)
  await writeFile(file, bytes)
  const decoder = { rawExtensions, decodeRaw }
  const db = join(dir, 'library.sqlite3')
  let library = openLibrary(db, decoder)
  try {
    const [entry] = await library.scan([file])
    assert.equal(entry.raw, true)
    assert.equal(library.cameraInfo(entry.id), undefined)
    const expected = { make: 'ImageStride', model: 'sample' }
    const normal = await library.read(entry.id)
    assert.deepEqual(library.cameraInfo(entry.id), expected)
    assert.equal(normal.readUInt32BE(16), 80)
    assert.equal(normal.readUInt32BE(20), 120)
    assert.equal(await library.read(entry.id, true), normal)
    const copy = { ...entry, id: library.copy(entry.id), thumb: thumbnail }
    assert.deepEqual(library.cameraInfo(copy.id), expected)
    assert.equal(await library.read(copy.id), normal)
    library.save(project([{ ...entry, thumb: thumbnail }, copy]))
    library.close()
    library = openLibrary(db, decoder)
    const photos = library.load().projects[0].photos
    for (const p of photos) assert.deepEqual(p.camera, expected)
    assert.deepEqual(await readFile(file), bytes)
  } finally {
    library.close()
  }
})

test('自动高清只借用同一原件的完成帧，不排队也不改变淘汰顺序', async (t) => {
  const dir = await folder(t)
  const files = ['a', 'b', 'c'].map(name => join(dir, name + '.rw2'))
  for (const file of files) await writeFile(file, 'first')
  const started = Promise.withResolvers<void>()
  const resume = Promise.withResolvers<void>()
  let jobs = 0
  const lib = openLibrary(':memory:', {
    rawExtensions,
    async decodeRaw(path: string) {
      if (++jobs === 1) {
        started.resolve()
        await resume.promise
      }
      return readFile(path)
    },
  }, true)
  lib.resizeRawCache(10) // Two five-byte frames.
  try {
    const [a, b, c] = await lib.scan(files)
    const borrow = (id: string) => lib.read(id, true)
    await assert.rejects(borrow(a.id), /缓存/)
    assert.equal(jobs, 0)
    const foreground = lib.read(a.id)
    await started.promise
    await assert.rejects(borrow(a.id), /缓存/)
    resume.resolve()
    const first = await foreground
    const next = await lib.read(b.id)
    assert.equal(await borrow(a.id), first)
    assert.equal(await borrow(lib.copy(a.id)), first)
    await lib.read(c.id)
    await assert.rejects(borrow(a.id), /缓存/)
    assert.equal(await borrow(b.id), next)
    await writeFile(files[1], 'modified')
    await assert.rejects(borrow(b.id), /缓存/)
    assert.equal(jobs, 3)
    assert.equal(String(await lib.read(b.id)), 'modified')
    assert.equal(jobs, 4)
  } finally {
    resume.resolve()
    await lib.close()
  }
})

test('普通 RAW 按字节收缩，回收不打断在途解码或清除相机信息', async t => {
  const dir = await folder(t)
  const files = ['a', 'b', 'c', 'd', 'e'].map(name => join(dir, name + '.nef'))
  for (const file of files) await writeFile(file, 'raw')
  const started = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>()
  let jobs = 0
  const lib = openLibrary(':memory:', {
    rawExtensions,
    async decodeRaw(file: string, notify: (data: object) => void) {
      jobs++
      notify({ iso: 400 })
      if (file === files[4]) { started.resolve(); await resume.promise }
      return Buffer.alloc(file === files[3] ? 10 : 3)
    },
  }, true, { discard() {}, idle() {}, configure: async () => ({ enabled: false }) })
  try {
    const photos = await lib.scan(files)
    lib.save(project(photos.map(p => ({ ...p, raw: true, thumb: thumbnail }))))
    const [a,b,c,d,e] = photos.map(p => p.id)
    const cached = () => lib.cachedExportRaws(photos.map(p => p.id))
    lib.resizeRawCache(9)
    for (const id of [a,b,c,d]) await lib.read(id)
    assert.deepEqual(await cached(), [a,b,c]) // Not capped at two. An oversize frame bypasses the cache.
    await lib.read(b)
    lib.resizeRawCache(6)
    assert.deepEqual(await cached(), [a,b]) // Selected A, then the last used B.
    const pending = lib.read(e)
    await started.promise
    lib.resizeRawCache(0)
    assert.deepEqual(await cached(), [])
    resume.resolve()
    assert.equal((await pending).length, 3)
    assert.deepEqual(lib.cameraInfo(a), { iso: 400 })
    assert.deepEqual(lib.cameraInfo(e), { iso: 400 })
    lib.resizeRawCache(9)
    assert.deepEqual(await cached(), [])
    assert.equal(jobs, 5)
    await lib.read(e)
    assert.deepEqual(await cached(), [e])
  } finally { resume.resolve(); await lib.close() }
})

test('批量导出只借原件和解码器都匹配的完成帧，冷读不挤占编辑缓存', async t => {
  const dir = await folder(t)
  const files = ['a.nef', 'b.nef', 'c.nef'].map(name => join(dir, name))
  for (const file of files) await writeFile(file, 'raw')
  let version = 'v1', probes = 0, decodes = 0
  const lib = openLibrary(':memory:', {
    rawExtensions,
    async expectedRawVariant() {
      probes++
      return pngVariant('libraw-native', version)
    },
    async decodeRaw(file: string, _notify: unknown, { onVariant }) {
      decodes++
      onVariant(pngVariant('libraw-wasm', 'fallback', true))
      return readFile(file)
    },
  }, true)
  try {
    const [a, b, c] = await lib.scan(files)
    lib.resizeRawCache(6) // Two three-byte frames.
    const copy = lib.copy(a.id)
    const output = (id: string) => lib.read(id, false, undefined, true)
    const first = await lib.read(a.id)
    await lib.read(b.id)
    const before = probes
    assert.deepEqual(await lib.cachedExportRaws([c.id, { id: a.id }, copy, b.id]), [copy, b.id])
    assert.equal(probes, before + 1)
    assert.equal(await output(a.id), first)
    assert.equal(decodes, 2)
    await output(c.id)
    await assert.rejects(lib.read(c.id, true), /缓存/)
    const all = [a.id, b.id, c.id]
    assert.deepEqual(await lib.cachedExportRaws(all), [a.id, b.id])
    version = 'v2'
    assert.deepEqual(await lib.cachedExportRaws(all), [])
    version = 'v1'
    await lib.read(c.id)
    assert.deepEqual(await lib.cachedExportRaws(all), [b.id, c.id])
    await writeFile(files[1], 'changed')
    await rename(files[2], files[2] + '.moved')
    assert.deepEqual(await lib.cachedExportRaws(all), [])
    assert.equal(String(await output(b.id)), 'changed')
    assert.equal(decodes, 5)
  } finally { await lib.close() }
})

test('取消独占导出放弃解码，并发编辑接管的帧留在内存', async t => {
  const file = join(await folder(t), 'shared.nef')
  await writeFile(file, 'raw')
  let decodes = 0
  const started = Promise.withResolvers<void>()
  const retry = Promise.withResolvers<void>()
  const editing = Promise.withResolvers<void>()
  const resume = Promise.withResolvers<void>()
  const lib = openLibrary(':memory:', {
    rawExtensions,
    async expectedRawVariant() { if (decodes === 2) editing.resolve() },
    async decodeRaw(_file: string, _notify: unknown, { signal }) {
      if (++decodes === 1) return new Promise((_, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason))
        started.resolve()
      })
      retry.resolve()
      await resume.promise
      return Buffer.from('shared')
    },
  })
  try {
    const [{ id }] = await lib.scan([file])
    const controller = new AbortController()
    const cancelled = lib.read(id, false, controller.signal, true)
    await started.promise
    controller.abort()
    await assert.rejects(cancelled, { name: 'AbortError' })
    await assert.rejects(lib.read(id, true), /缓存/)
    const exporting = lib.read(id, false, undefined, true)
    await retry.promise
    const editor = lib.read(id)
    await editing.promise
    const request = [id]
    assert.deepEqual(await lib.cachedExportRaws(request), [])
    resume.resolve()
    const result = await editor
    assert.equal(await exporting, result)
    assert.equal(await lib.read(id, true), result)
    assert.deepEqual(await lib.cachedExportRaws(request), [id])
    assert.equal(decodes, 2)
  } finally {
    resume.resolve()
    await lib.close()
  }
})

for (const mode of ['独占', '共享', '取消', '移除副本']) {
  test('移除同源照片时只保留仍获授权的 RAW 导出借用 · ' + mode, async t => {
    const file = join(await folder(t), 'alias.nef')
    await writeFile(file, 'raw')
    const started = Promise.withResolvers<AbortSignal>()
    const joined = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    let jobs = 0, requests = 0
    const lib = openLibrary(':memory:', {
      rawExtensions,
      async expectedRawVariant() {
        if (++requests === 3) joined.resolve()
      },
      async decodeRaw(_file: string, notify: (value: object) => void, { signal }) {
        if (++jobs === 2) {
          started.resolve(signal)
          await resume.promise
        }
        notify({ model: 'test' })
        return Buffer.from('frame')
      },
    })
    try {
      const [source] = await lib.scan([file])
      const a = { ...source, thumb: thumbnail }
      // Create and save B before A owns a decode. Only A has an editing link.
      const b = { ...a, id: lib.copy(a.id), copyOf: a.id }
      lib.save(project([a, b]))
      await lib.read(a.id)
      lib.resizeRawCache(0) // Evict the pixels but keep A's editing link.
      lib.resizeRawCache(100)
      const controller = new AbortController()
      const output = (id: string) => lib.read(id, false, controller.signal, true)
      const result = output(b.id)
      const signal = await started.promise
      const shared = mode === '共享' || mode === '取消'
      const reads = Promise.allSettled(shared ? [result, lib.read(a.id)] : [result])
      if (shared) {
        await joined.promise
        await new Promise<void>(resolve => setImmediate(resolve))
      }
      const removed = mode === '移除副本' ? b : a
      lib.save(project([removed === a ? b : a]))
      assert.equal(signal.aborted, removed === b)
      if (mode === '取消') {
        controller.abort()
        assert.ok(signal.aborted)
      }
      resume.resolve()
      const [copy, editor] = await reads
      if (removed === b || mode === '取消') assert.equal(copy.status, 'rejected')
      else assert.deepEqual(copy, { status: 'fulfilled', value: Buffer.from('frame') })
      if (shared) assert.equal(editor.status, 'rejected')
      if (removed === a) await assert.rejects(lib.read(b.id, true), /缓存/)
      assert.deepEqual(await lib.cachedExportRaws([removed.id]), [])
      const exportRead = (id: string) => lib.read(id, false, undefined, true)
      await assert.rejects(exportRead(removed.id), /未找到原片/)
      await assert.rejects(exportRead('unknown'), /未找到原片/)
      assert.equal(jobs, 2)
    } finally {
      resume.resolve()
      await lib.close()
    }
  })
}

test('项目加载不触发解码，虚拟副本共享原片，重新定位后各自保留拍摄参数', async (t) => {
  const dir = await folder(t)
  const file = join(dir, 'test.nef')
  const db = join(dir, 'library.sqlite3')
  await writeFile(file, 'first')
  let calls = 0
  const decoder = {
    rawExtensions: ['nef'],
    async decodeRaw(path: string, notify: (camera: { model: string }) => void) {
      const name = await readFile(path, 'utf8')
      calls++
      notify({ model: name })
      return Buffer.from(name)
    },
  }
  let library = openLibrary(db, decoder, true)
  try {
    const [entry] = await library.scan([file])
    library.save(project([{ ...entry, thumb: thumbnail }]))
    library.close()
    library = openLibrary(db, decoder, true)
    assert.equal(library.load().projects[0].photos[0].camera, undefined)
    assert.equal(calls, 0)
    const a = entry.id,
      b = library.copy(a)
    assert.deepEqual(
      (await Promise.all([library.read(a), library.read(b)])).map((x) => x.toString()),
      ['first', 'first'],
    )
    assert.equal(calls, 1)
    const info = library.cameraInfo(a)
    info.model = 'modified'
    assert.deepEqual(library.cameraInfo(b), { model: 'first' })
    assert.equal(await library.read(a), await library.read(b))
    assert.equal(calls, 1)
    library.save(
      project([
        { ...entry, thumb: '' },
        { ...entry, id: b, thumb: thumbnail },
      ]),
    )
    assert.deepEqual(library.load().projects[0].photos[0].camera, { model: 'first' })
    const moved = join(dir, 'new', 'test.nef')
    await mkdir(join(dir, 'new'))
    await writeFile(moved, 'second')
    await rename(file, join(dir, 'archived.nef'))
    const result = await library.relocate(a, chooseOriginal(moved))
    assert.equal(result.status, 'ok')
    assert.equal(result.verified, false)
    assert.equal(library.cameraInfo(a), undefined)
    assert.equal(String(await library.read(a)), 'second')
    assert.deepEqual(library.cameraInfo(a), { model: 'second' })
    assert.deepEqual(library.cameraInfo(b), { model: 'first' })
    await rename(join(dir, 'archived.nef'), file)
    assert.equal(String(await library.read(b)), 'first')
    library.save(project([]))
    assert.equal(library.cameraInfo(a), undefined)
    assert.equal(library.cameraInfo(b), undefined)
  } finally {
    library.close()
  }
})
