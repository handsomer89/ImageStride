import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { test, type TestContext } from 'node:test'
import { LibRaw } from '@colorhythm/libraw-wasm'
import { openLibrary } from '../../desktop/library.cjs'
import { decodeRaw, indexRaw, rawExtensions } from '../../desktop/raw.cjs'
import { decode } from '../../desktop/thumbnails.cjs'
import sharp from 'sharp'
import { sampleBytes } from '../../desktop/originals/sample.cjs'
import { createRawCache } from '../../desktop/raw/startup-cache.cjs'
import { makeDng } from '../fixtures/dng.mjs'

const thumb = 'data:image/png;base64,AA=='
async function folder(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'imagestride-raw-startup-'))
  t.after(() => rm(root, { force: true, recursive: true }))
  return root
}

test('离线检索原样列出 WASM 兼容解码器的机型、压缩限制和桌面导入后缀', async () => {
  const js = await readFile(new URL('../../public/help/cameras.js', import.meta.url), 'utf8')
  const data = JSON.parse(js.split('window.ImageStrideCameras = ')[1])
  await LibRaw.initialize()
  assert.equal(data.version, LibRaw.version())
  assert.deepEqual(data.models, LibRaw.cameraList())
  assert.equal(data.models.length, LibRaw.cameraCount())
  assert.ok(data.models.some((entry: string) => entry.includes('Nikon Z 8 (HE/HE*')))
  assert.deepEqual(data.extensions, rawExtensions)
  assert.equal(new Set(rawExtensions).size, rawExtensions.length)
  for (const ext of ['cr3', 'arw', 'arq', 'nef', 'raf', 'orf', 'rw2', 'dng', 'pef', 'k25'])
    assert.ok(rawExtensions.includes(ext))
})

test('离线帮助和说明文档区分原生解码器与 WASM 兼容版本', async () => {
  const text = (path: string) => readFile(new URL('../../' + path, import.meta.url), 'utf8')
  const notice = await text('desktop/raw/NOTICE.md')
  const native = notice.match(/libraw\.org\/data\/LibRaw-([0-9.]+)\.tar\.gz/)?.[1]
  assert.ok(native)
  await LibRaw.initialize()
  const wasm = LibRaw.version().split('-')[0]
  for (const path of ['public/help/guide.js', 'README.md', 'README.en.md', 'docs/raw-info.md']) {
    const body = await text(path)
    assert.ok(body.includes('LibRaw ' + native), path)
    assert.ok(body.includes('LibRaw ' + wasm), path)
    assert.match(body, /WebAssembly/, path)
  }
})

test('RAW 批量导入只返回缩略图，竖拍尺寸、抽样校验与正式解码独立', async (t) => {
  const dir = await folder(t)
  const name = join(dir, 'portrait.DNG')
  const data = makeDng(6, 1000, 700)
  await writeFile(name, data)
  const lib = openLibrary(':memory:', { decodeRaw, indexRaw, rawExtensions })
  try {
    const [raw] = await lib.scan([name])
    assert.equal(await lib.photoIndex(name), undefined)
    const result = await lib.photoIndex(raw.id)
    const { width, height } = await sharp(decode(result.thumb).data).metadata()
    assert.deepEqual([result.width, result.height], [700, 1000])
    assert.deepEqual([width, height], [238, 340])
    assert.equal(result.camera.make, 'ImageStride')
    assert.deepEqual(lib.cameraInfo(raw.id), result.camera)
    lib.save({ active: 'p', projects: [{ id: 'p', photos: [{ ...raw, ...result }] }] })
    assert.equal(await lib.photoIndex(raw.id), undefined)
    const full = await lib.read(raw.id)
    assert.deepEqual([full.readUInt32BE(16), full.readUInt32BE(20)], [700, 1000])
    assert.deepEqual(await readFile(name), data)
    const odd = join(dir, 'odd.dng')
    await writeFile(odd, makeDng(1, 1001, 700))
    assert.equal(await indexRaw(odd, true), undefined)
  } finally {
    lib.close()
  }
})

test('快速缩略图失败时回到完整解码，读取期间变化的原片不入库', async (t) => {
  const dir = await folder(t)
  const name = join(dir, 'camera.ARQ')
  const data = Buffer.alloc(550_000, 21)
  await writeFile(name, data)
  let attempts = 0
  const lib = openLibrary(':memory:', {
    rawExtensions,
    async indexRaw() {
      if (!attempts++) throw Error('half-size unavailable')
      await writeFile(name, 'changed')
      return { png: new ArrayBuffer(1), width: 20, height: 40 }
    },
    async decodeRaw() {
      return Buffer.from('normal')
    },
  })
  try {
    const [first] = await lib.scan([name])
    assert.equal(first.raw, true)
    assert.equal(await lib.photoIndex(first.id), undefined)
    assert.equal(String(await lib.read(first.id)), 'normal')
    const [second] = await lib.scan([name])
    await assert.rejects(lib.photoIndex(second.id), /发生了变化/)
    assert.equal(lib.cameraInfo(second.id), undefined)
  } finally {
    lib.close()
  }
})

test('启动缓存只复用当前档位，重启可读，换图、损坏、原片变化或离线时失效', async (t) => {
  const dir = await folder(t)
  const file = join(dir, 'one.nef')
  const db = join(dir, 'project.sqlite3')
  const saved = join(dir, 'last-raw-v1.cache')
  await writeFile(file, 'first')
  let jobs = 0
  const decoder = {
    rawExtensions,
    async decodeRaw(path: string, level: number, notify: (camera: object) => void, recover: boolean) {
      jobs++
      notify({ model: 'Test', bayer: true })
      return Buffer.from([await readFile(path, 'utf8'), level, recover].join('|'))
    },
  }
  await createRawCache(dir, false).configure(true)
  const open = () => openLibrary(db, decoder, false, createRawCache(dir, false))
  let lib = open()
  const [entry] = await lib.scan([file])
  const photo = { ...entry, thumb, edit: { develop: { fbdd: 1, recover: true } } }
  const project = { active: 'p', projects: [{ id: 'p', current: entry.id, photos: [photo] }] }
  const read = () => lib.read(entry.id, 1, true)
  const reopen = async () => {
    await lib.close()
    lib = open()
    lib.loadTransfer()
  }
  try {
    const first = await read()
    lib.save(project)
    await lib.read(entry.id) // An unedited comparison must not replace the active variant.
    await reopen()
    assert.deepEqual(await read(), first)
    assert.equal(jobs, 2)
    assert.equal(lib.cameraInfo(entry.id).model, 'Test')
    await reopen()
    await writeFile(saved, Buffer.alloc(64))
    assert.deepEqual(await read(), first)
    assert.equal(jobs, 3)
    await reopen()
    await writeFile(file, 'other')
    assert.equal(String(await read()), 'other|1|true')
    assert.equal(jobs, 4)
    await reopen()
    await rm(file)
    await assert.rejects(read())
    await lib.close()
    await assert.rejects(stat(saved), { code: 'ENOENT' })
  } finally {
    await lib.close()
  }
})

test('启动缓存仅一份，关闭清除且重启保留偏好，残留临时文件清理', async (t) => {
  const dir = await folder(t)
  const name = join(dir, 'last-raw-v1.cache')
  const source = join(dir, 'photo.cr2')
  await writeFile(source, 'source')
  await writeFile(name + '.part', 'broken')
  const stats = await stat(source)
  let cache = createRawCache(dir, true)
  assert.deepEqual(await cache.configure(), { enabled: false, limitMiB: 96 })
  await assert.rejects(stat(name + '.part'), { code: 'ENOENT' })
  const data = Buffer.from('frame')
  await cache.save('a:0', source, stats, data)
  await assert.rejects(stat(name), { code: 'ENOENT' })
  assert.deepEqual(await cache.configure(true), { enabled: true, limitMiB: 96 })
  await cache.save('a:0', source, stats, data)
  assert.equal(await cache.load('a:1', source, stats), undefined)
  await cache.save('a:1', source, stats, data)
  assert.equal(await cache.load('b:1', source, stats), undefined)
  await cache.save('b:1', source, stats, data)
  await cache.configure(false)
  await assert.rejects(stat(name), { code: 'ENOENT' })
  cache = createRawCache(dir, false)
  assert.deepEqual(await cache.configure(), { enabled: false, limitMiB: 128 })
  await cache.save('a:1', source, stats, data)
  await assert.rejects(stat(name), { code: 'ENOENT' })
  await assert.rejects(cache.configure('off'), /无效/)
  await cache.configure(true)
  await cache.save('a:1', source, stats, data)
  assert.deepEqual(await cache.load('a:1', source, stats), data)
  assert.equal((await readFile(name)).includes(Buffer.from(source)), false)
})

test('旧版未记录同意时不读写留存的 PNG，用户可清除或恢复，关闭标记优先', async (t) => {
  const dir = await folder(t)
  const name = join(dir, 'last-raw-v1.cache')
  const file = join(dir, 'original.nef')
  const frame = Buffer.from('old')
  await writeFile(file, 'source')
  const info = await stat(file)
  const open = () => createRawCache(dir, false)
  const legacy = open()
  await legacy.configure(true)
  await legacy.save('a', file, info, frame)
  await rm(name + '.on') // 1.0.0 recorded opt-out only.
  const original = await readFile(name)
  let cache = open()
  assert.deepEqual(await cache.configure(), { enabled: false, limitMiB: 128, retained: true })
  assert.equal(await cache.load('a', file, info), undefined)
  await cache.discard()
  await cache.save('b', file, info, Buffer.from('new'))
  assert.deepEqual(await readFile(name), original)
  await cache.configure(true)
  cache = open()
  assert.deepEqual(await cache.load('a', file, info), frame)
  await writeFile(name + '.off', '')
  cache = open()
  assert.deepEqual(await cache.configure(), { enabled: false, limitMiB: 128 })
  await assert.rejects(stat(name), { code: 'ENOENT' })
  await rm(name + '.on')
  await rm(name + '.off')
  await writeFile(name, original)
  await open().configure(false)
  await assert.rejects(stat(name), { code: 'ENOENT' })
})

test('升级分离缓存目录后，未授权的旧 PNG 仍可见，停用时清除新旧两处文件', async (t) => {
  const profile = await folder(t)
  const directory = await folder(t)
  const old = join(profile, 'last-raw-v1.cache')
  const current = join(directory, 'last-raw-v1.cache')
  await writeFile(old, 'private')
  await writeFile(old + '.part', 'unfinished')
  const open = () => createRawCache(directory, false, profile)
  const cache = open()
  assert.deepEqual(await cache.configure(), { enabled: false, limitMiB: 128, retained: true })
  await assert.rejects(stat(old + '.part'), { code: 'ENOENT' })
  await cache.discard()
  assert.equal(await readFile(old, 'utf8'), 'private')
  await cache.configure(true)
  await writeFile(current, 'another')
  assert.deepEqual(await cache.configure(false), { enabled: false, limitMiB: 128 })
  for (const file of [old, current]) await assert.rejects(stat(file), { code: 'ENOENT' })
  await writeFile(old, 'interrupted shutdown')
  assert.deepEqual(await open().configure(), { enabled: false, limitMiB: 128 })
  await assert.rejects(stat(old), { code: 'ENOENT' })
})

test('启动缓存绑定实际 PNG 解码器及版本，原生恢复或升级后不命中旧的回退帧', async (t) => {
  const dir = await folder(t)
  const file = join(dir, 'test.dng')
  const database = join(dir, 'project.sqlite3')
  const source = makeDng()
  await writeFile(file, source)
  const frame = await decodeRaw(file)
  const png = { format: 'png', bits: 8, transfer: 'srgb', fbdd: 0, recover: false }
  const native = { ...png, decoder: 'libraw-native', version: '0.22.3-Release', fallback: false }
  const wasm = { ...png, decoder: 'libraw-wasm', version: '0.22.1-Release', fallback: true }
  let expected = native
  let actual = wasm
  let jobs = 0
  const decoder = {
    rawExtensions,
    expectedRawVariant: async () => expected,
    async decodeRaw(_path: string, _level: number, notify: (info: object) => void, _recover: boolean,
      { onVariant }: { onVariant: (variant: object) => void }) {
      jobs++
      onVariant(actual)
      notify({ model: 'fixture' })
      return frame
    },
  }
  await createRawCache(dir, false).configure(true)
  const open = () => openLibrary(database, decoder, false, createRawCache(dir, false))
  let lib = open()
  const [photo] = await lib.scan([file])
  const read = () => lib.read(photo.id)
  const restart = async () => {
    await lib.close()
    lib = open()
    lib.loadTransfer()
  }
  try {
    assert.deepEqual(await read(), frame)
    lib.save({ active: 'p', projects: [{ id: 'p', photos: [{ ...photo, thumb }] }] })
    assert.deepEqual(await lib.read(photo.id, 0, false, true), frame)
    // A transient native failure must not change preview/export pixels or
    // pay for a second decode while this fallback is still in the LRU.
    actual = native
    assert.deepEqual(await read(), frame)
    assert.equal(jobs, 1)
    expected = actual = wasm
    await restart()
    assert.deepEqual(await read(), frame)
    assert.equal(jobs, 1) // The failed helper's actual result was stored as WASM.
    expected = actual = native
    await restart()
    assert.deepEqual(await read(), frame)
    assert.equal(jobs, 2)
    await restart()
    assert.deepEqual(await read(), frame)
    assert.equal(jobs, 2)
    expected = actual = { ...native, version: '0.22.4-Release' }
    await restart()
    assert.deepEqual(await read(), frame)
    assert.equal(jobs, 3)
    expected = actual = wasm
    assert.deepEqual(await read(), frame)
    assert.equal(jobs, 4) // In-memory renders are isolated too.
    assert.deepEqual(await readFile(file), source)
  } finally {
    await lib.close()
  }
})

test('启动缓存拒绝位深、传递函数、直接 WASM 与回退标记不符的结果', async (t) => {
  const dir = await folder(t)
  const file = join(dir, 'test.dng')
  await writeFile(file, makeDng())
  const info = await stat(file)
  const frame = await decodeRaw(file)
  const cache = createRawCache(dir, false)
  const variant = { decoder: 'libraw-wasm', version: '0.22.1-Release', format: 'png', bits: 8,
    transfer: 'srgb', fbdd: 0, recover: false, fallback: true }
  await cache.configure(true)
  for (const change of [{ format: 'rgb16' }, { bits: 16 }, { transfer: 'linear' }, { fallback: false },
    { fbdd: 2 }, { recover: true }]) {
    await cache.save('owner', file, info, frame, variant)
    assert.equal(await cache.load('owner', file, info, { ...variant, ...change }), undefined)
  }
  const invalidPng = Buffer.from(frame)
  invalidPng[24] = 16
  await cache.save('owner', file, info, invalidPng, variant)
  await assert.rejects(stat(join(dir, 'last-raw-v1.cache')), { code: 'ENOENT' })
})

test('旧版已校验但未区分后端的缓存默认保留不读取，同意后过期重建', async (t) => {
  const dir = await folder(t)
  const file = join(dir, 'source.dng')
  const path = join(dir, 'last-raw-v1.cache')
  const original = makeDng()
  await writeFile(file, original)
  const info = await stat(file)
  const frame = await decodeRaw(file)
  const key = JSON.stringify(['ImageStride-raw-v2-native-0.22.3-wasm-0.22.1', 'a', file,
    info.dev, info.ino, info.size, info.mtimeMs, info.ctimeMs])
  const hash = createHash('sha256').update(key).update(sampleBytes(original).digest).update(frame).digest()
  const legacy = Buffer.concat([hash, frame])
  await writeFile(path, legacy)
  const cache = createRawCache(dir, false)
  assert.deepEqual(await cache.configure(), { enabled: false, limitMiB: 128, retained: true })
  assert.equal(await cache.load('a', file, info), undefined)
  assert.deepEqual(await readFile(path), legacy)
  await cache.configure(true)
  assert.equal(await cache.load('a', file, info), undefined)
  await assert.rejects(stat(path), { code: 'ENOENT' })
})
