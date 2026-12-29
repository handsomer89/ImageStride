import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import {
  lstat, link, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, symlink, unlink, writeFile,
} from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, relative, sep } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test, { type TestContext } from 'node:test'
import { PNG } from 'pngjs'
import { cleanup, confirmation, options } from '../../desktop/uninstall.cjs'
import { oldCache } from '../../desktop/storage.cjs'
import { layout, removeEngine } from '../../desktop/uninstall/engine.cjs'
import { openLibrary } from '../../desktop/library.cjs'
import { adopt } from '../../desktop/generation/service.cjs'
import { packs } from '../../desktop/generation/engine-catalog.cjs'
import { activate, installation } from '../../desktop/generation/runtime.cjs'
import { catalogs, registry } from '../../desktop/models/locations.cjs'
import { writeRuntime } from './generationEngineFixture.ts'

const png = PNG.sync.write({ width: 1, height: 1, data: Buffer.from([1, 2, 3, 255]) })
const sha = (data: string) => createHash('sha256').update(data).digest('hex')
const chosen = (bits: string) => options(['ImageStride.exe', '--imagestride-uninstall=' + bits], '2052')
const log = '{"at":1,"event":"app.ready","level":"info","repeat":1}\n'

async function fixture(t: TestContext) {
  const parent = await realpath(tmpdir())
  const work = await mkdtemp(join(parent, 'stride-uninstall-'))
  t.after(async () => {
    assert.equal(dirname(work), parent)
    assert.equal(await realpath(work), work)
    await rm(work, { recursive: true, force: true })
  })
  const profile = join(work, 'ImageStride')
  await mkdir(profile)
  const install = join(work, 'program')
  const database = join(profile, 'library.sqlite3')
  const clearStorageData = t.mock.fn(async () => {})
  const session = { defaultSession: { clearStorageData } }
  const run = (bits: string, confirm = () => false) =>
    cleanup({ profile, install, choices: chosen(bits), confirm, session })
  const put = async (name: string, contents: Buffer | string) => {
    const file = join(profile, name)
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, contents)
    return file
  }
  return { profile, install, database, work, run, put, clearStorageData }
}

test('卸载入口仅接受交互卸载器约定的三个开关，不接受其他路径、升级或静默参数', () => {
  assert.deepEqual(chosen('100'), { caches: true, models: false, personal: false })
  assert.throws(() => chosen('11'))
  assert.throws(() => chosen('x11'))
  for (const flag of ['/S', '--updated', '--user-data-dir=X'])
    assert.throws(() => options(['app', '--imagestride-uninstall=111', flag], '2052'))
  assert.throws(() => options(['app', '--imagestride-uninstall=111'], undefined))
  for (const english of [true, false]) {
    const prompt = confirmation(english)
    assert.equal(prompt.defaultId, 0)
    assert.equal(prompt.cancelId, 0)
    assert.match(prompt.detail, english ? /cannot be recovered/ : /无法恢复/)
    assert.match(prompt.detail, english ? /Original and exported/ : /原片和导出/)
  }
})

test('默认清理只删除经识别的临时文件、缓存和日志，原片、导出和未知文件留在原处', async t => {
  const { run, put, clearStorageData } = await fixture(t)
  const raw = Buffer.concat([Buffer.alloc(32), png])
  const remove = [
    await put('last-raw-v1.cache', raw),
    await put('last-raw-v1.cache.part', raw),
    await put('diagnostics/events-0.jsonl', log),
    await put('diagnostics/events-1.jsonl', 'corrupt'),
    await put('Cache/Cache_Data/index', 'corrupt'),
    await put('hub/' + sha('unrecognized') + '.islook', 'corrupt'),
    await put('GPUCache/data_3', Buffer.from('c3ca04c100000200', 'hex')),
    await put('hub/' + sha('cached') + '.isflow', 'cached'),
    await put('vision-backends-v1.json', JSON.stringify([{ key: sha('abc'), failed: false, warm: [], cold: [] }])),
  ]
  const keep = [
    'library.sqlite3', 'projects/旅行.isproject', 'Cache/重要.isproject', 'Cache/重要.isproject-journal',
    'asset-cache/hub/工作.ISPROJECT', 'asset-cache/hub/工作.ISPROJECT.lock',
    'generated/ImageStride-2000-01-01-12345678-abc.png', 'GPUCache/export.png', 'Cache/original.3FR', 'Code Cache/camera.SRW',
    'diagnostics/private.txt', 'last-raw-v1.cache.off',
    'window.json', 'generation.json', 'models/.face_landmarker.task.part',
    'models/private.onnx', 'engines/unknown/runtime.dll', 'generation-temp/session-secret/photo.dng',
  ]
  keep.push('hub/' + createHash('sha256').update(png).digest('hex') + '.webp')
  const retained = await Promise.all(keep.map(item => put(item, png)))
  assert.equal(await run('100', assert.fail), true)
  for (const file of remove) assert.equal(existsSync(file), false, file)
  for (const file of retained) assert.deepEqual(await readFile(file), png)
  assert.equal(clearStorageData.mock.callCount(), 0)
})

test('设置清理不计入或删除独立项目、打开锁和 SQLite 恢复文件', async t => {
  const { profile, put } = await fixture(t)
  const base = 'generation-temp/session-123ABC/照片.isproject'
  const files = await Promise.all(['', '.lock', '-journal', '-wal', '-shm'].map(s => put(base + s, png)))
  const cache = await put('generation-temp/session-123ABC/output.tmp', '123')
  assert.equal(await oldCache(profile, false), 3)
  assert.equal(await oldCache(profile, true), 3)
  assert.equal(existsSync(cache), false)
  for (const file of files) assert.deepEqual(await readFile(file), png)
})

test('项目二次确认保护编辑、生成原图和设置；仅可删除当前项目中可证明属于应用的生成图', async t => {
  const { profile, database, put, run, clearStorageData } = await fixture(t)
  const app = openLibrary(database, { rawExtensions: [] })
  const picture = async (platform: string) => adopt(profile, png, app, platform)
  const generated = await picture('win32')
  const legacy = await picture('linux')
  const replaced = await picture('win32')
  const orphan = await picture('win32')
  const original = await put('generated/ImageStride-2026-12-29-12345678-abc.png', png)
  const exported = await put('generated/导出.png', png)
  const pref = await put('window.json', 'corrupt')
  const settings = await put('generation.json', 'corrupt')
  await put('Local Storage/leveldb/CURRENT', 'MANIFEST-000001\n')
  await put('Local Storage/leveldb/MANIFEST-000001', 'synthetic')
  const imported = await app.scan([original])
  const photos = [generated, legacy, replaced, ...imported]
  for (const item of photos) await app.read(item.id)
  const thumb = 'data:image/png;base64,AA=='
  app.save({ projects: [{ id: 'active', photos: photos.map(photo => ({ ...photo, thumb })) }], active: 'active' })
  await app.close()
  const output = (photo: { name: string }) => join(profile, 'generated', photo.name)
  await rename(output(replaced), output(replaced) + '.bak')
  await writeFile(output(replaced), png)
  for (const bits of ['100', '010', '001']) {
    assert.equal(await run(bits), true)
    assert.ok(existsSync(database) && existsSync(pref))
    assert.deepEqual(await readFile(output(generated)), png)
    assert.equal(clearStorageData.mock.callCount(), 0)
  }
  assert.equal(await run('001', () => true), true)
  for (const file of [database, pref, settings, output(generated)]) assert.equal(existsSync(file), false, file)
  for (const file of [original, exported, output(legacy), output(replaced), output(orphan)])
    assert.deepEqual(await readFile(file), png)
  assert.equal(clearStorageData.mock.callCount(), 1)
  assert.deepEqual(clearStorageData.mock.calls[0].arguments, [
    { origin: 'stride://editor', storages: ['localstorage', 'indexdb'] },
  ])
})

test('拒绝陌生 SQLite 数据库和混入私人文件的浏览器存储，不清空整个资料库', async t => {
  const { database, put, run, clearStorageData } = await fixture(t)
  const other = new DatabaseSync(database)
  other.exec('CREATE TABLE business(id TEXT PRIMARY KEY)')
  other.close()
  const saved = await readFile(database)
  const exportPath = await put('IndexedDB/stride_editor_0.indexeddb.leveldb/export.png', png)
  assert.equal(await run('111', () => true), false)
  assert.deepEqual(await readFile(database), saved)
  assert.deepEqual(await readFile(exportPath), png)
  assert.equal(clearStorageData.mock.callCount(), 0)
})

test('禁止资料库与缓存目录联接、硬链接及重定向 SQLite 日志，未知文件仍保留', async t => {
  const { profile, work, put, database, run } = await fixture(t)
  const outside = join(work, 'outside')
  await mkdir(outside)
  const external = join(outside, 'events-0.jsonl')
  await writeFile(external, log)
  await symlink(outside, join(profile, 'diagnostics'), 'junction')
  assert.equal(await run('100'), false)
  assert.equal(await readFile(external, 'utf8'), log)
  await rm(join(profile, 'diagnostics'))
  await mkdir(join(profile, 'diagnostics'))
  await link(external, join(profile, 'diagnostics/events-0.jsonl'))
  assert.equal(await run('100'), false)
  assert.ok(existsSync(join(profile, 'diagnostics/events-0.jsonl')))
  await put('library.sqlite3', 'untouched')
  await link(external, database + '-wal')
  assert.equal(await run('001', () => true), false)
  assert.equal(await readFile(database, 'utf8'), 'untouched')
  const linkDir = join(work, 'redirect')
  await symlink(profile, linkDir, 'junction')
  await assert.rejects(cleanup({ profile: linkDir, choices: chosen('100') }))
})

test('模型清理复核原始与自选新旧目录的登记、SHA-256、文件身份，跳过只读库和同名私人文件', async t => {
  const { profile, work, install, run, put } = await fixture(t)
  const text = 'synthetic'
  const file = 'fixture.onnx'
  const original = catalogs.models
  catalogs.models = [{ file, bytes: text.length, sha256: sha(text) }]
  t.after(() => { catalogs.models = original })
  const store = registry(profile, install)
  const dirs = ['current', 'old', 'unowned', 'changed', 'wrong', 'shared', 'int4'].map(dir => join(work, dir))
  const [current, , unowned, changed, wrong, shared, int4] = dirs
  store.save({ paths: { ...store.paths, models: current } })
  for (const dir of dirs) {
    await mkdir(dir)
    const target = join(dir, file)
    await writeFile(target, dir === wrong ? 'different' : text)
    if (dir !== unowned) store.policy('models', dir).record(target, await lstat(target, { bigint: true }))
    if (dir === changed) {
      await rename(target, target + '.bak')
      await writeFile(target, text)
    }
  }
  // A matching name and digest in a custom folder do not imply ownership.
  store.save({ paths: { ...store.paths, models: unowned } })
  await put('generation.json', JSON.stringify({ variant: 'turbo', external: shared, int4Folder: int4 }))
  const prior = await put('models/' + file, text)
  assert.equal(await run('100'), true)
  assert.ok(existsSync(prior))
  assert.equal(await run('010'), false) // A digest was wrong.
  assert.equal(existsSync(prior), false)
  for (const [i, dir] of dirs.entries()) assert.equal(existsSync(join(dir, file)), i >= 2, dir)
})

test('额外 CUDA 库逐项核验，完整清除后可重装，保留同名异内容的 DLL 和其他文件', async t => {
  const { run, put } = await fixture(t)
  const { targets, version } = createRequire(import.meta.url)('../../desktop/ai/cuda/assets.json')
  const previous = targets.win32.files
  targets.win32.files = { 'onnxruntime.dll': { bytes: 3, sha256: sha('ort') } }
  t.after(() => { targets.win32.files = previous })
  const slot = 'vision-ort-' + version + '-win32-x64/'
  const file = await put(slot + 'onnxruntime.dll', 'ort')
  assert.equal(await run('010'), true)
  assert.equal(existsSync(dirname(file)), false)
  await put(slot + 'onnxruntime.dll', 'bad')
  const unrelated = await put(slot + 'other.dll', 'private')
  assert.equal(await run('010'), false)
  assert.equal(await readFile(file, 'utf8'), 'bad')
  await writeFile(file, 'ort')
  assert.equal(await run('010'), true)
  assert.equal(existsSync(file), false)
  assert.equal(await readFile(unrelated, 'utf8'), 'private')
})

const { group } = createRequire(import.meta.url)('../../scripts/engine-layouts.cjs')
const lib = 'python_embeded/Lib/site-packages/torch/lib/'
const big = 4 * 1024 * 1024 + 1

test('三份官方引擎目录仅列文件名，父目录最后处理', () => {
  const totals = [71691, 76767, 74406]
  for (const [i, pack] of packs.entries()) {
    const dirs = layout(pack)
    const seen = new Set<string>()
    const sealed = new Set(['torch_cpu.dll', pack.library])
    let count = dirs.length
    for (const [dir, groups] of dirs) {
      assert.match(dir, /^(?:ComfyUI|python_embeded)(?:\/|$)/)
      assert.equal(seen.has(dir.slice(0, dir.lastIndexOf('/'))), false)
      seen.add(dir)
      count += groups.length
      for (const name of groups) {
        assert.doesNotMatch(name, /[\\/:]|[. ]$/)
        if (dir + '/' === lib) sealed.delete(name)
      }
    }
    assert.equal(count, totals[i])
    assert.equal(sealed.size, 0)
  }
  assert.throws(() => group([{ name: 'ComfyUI/../private', bytes: -1 }]))
})

async function engineFixture(t: TestContext) {
  const { profile, work } = await fixture(t)
  const home = join(profile, 'engines')
  const pack = packs[0]
  const engine = installation(home, pack)
  await mkdir(home)
  await activate(home, pack, new AbortController().signal, async (dir: string) => {
    const root = await writeRuntime(dir)
    for (const name of ['torch_cpu.dll', pack.library, 'dependency.dll'])
      await writeFile(join(root, lib, name), Buffer.alloc(big))
  })
  const ticket = join(engine, '.imagestride-engine.json')
  const index = []
  for (const name of await readdir(engine, { recursive: true })) {
    const file = join(engine, name)
    if (file === ticket) continue
    const info = await lstat(file)
    index.push({
      name: relative(engine, file).split(sep).join('/'),
      directory: info.isDirectory(),
    })
  }
  return { work, home, engine, ticket, index, run: () => removeEngine(home, pack, group(index)) }
}

test('引擎清理无需读取 DLL 或计算 CRC', async t => {
  const { engine, run } = await engineFixture(t)
  const fs = createRequire(import.meta.url)('node:fs')
  const read = t.mock.method(fs, 'readSync')
  await run()
  assert.equal(read.mock.callCount(), 0)
  assert.equal(existsSync(engine), false)
})

test('额外照片及未知目录不阻止清理和重新安装，旧目录单独保留', async t => {
  const { engine, run, ticket, home } = await engineFixture(t)
  const photo = join(engine, 'ComfyUI', '原片.png')
  const unknown = join(engine, 'private')
  await mkdir(unknown)
  await writeFile(photo, png)
  await writeFile(join(unknown, 'export.png'), png)
  await run()
  assert.deepEqual(await readFile(photo), png)
  assert.deepEqual(await readFile(join(unknown, 'export.png')), png)
  assert.equal(existsSync(ticket), false)
  assert.equal(existsSync(join(engine, 'python_embeded')), false)
  assert.equal(existsSync(join(engine, 'ComfyUI', 'comfyui_version.py')), false)
  await run()
  const runtime = await activate(home, packs[0], new AbortController().signal, writeRuntime)
  assert.ok(existsSync(runtime.python))
  const saved = (await readdir(home)).find(name => name.includes('.preserved-'))!
  assert.deepEqual(await readFile(join(home, saved, 'ComfyUI', '原片.png')), png)
})

test('链接和联接目录保留，其他运行文件清理，打断后仍可继续', async t => {
  const { engine, work, run, index } = await engineFixture(t)
  const folder = join(engine, 'ComfyUI')
  const target = join(work, 'private')
  await mkdir(target)
  await writeFile(join(target, 'other.py'), 'OK')
  for (const name of ['modified', 'linked', 'junction']) {
    const dir = 'ComfyUI/' + name
    index.push({ name: dir, directory: true })
    index.push({ name: dir + '/other.py', directory: false })
    if (name !== 'junction') await mkdir(join(folder, name))
  }
  await symlink(target, join(folder, 'junction'), 'junction')
  await link(join(target, 'other.py'), join(folder, 'linked/other.py'))
  await writeFile(join(folder, 'modified/other.py'), 'NO')
  const other = Buffer.alloc(big)
  await writeFile(join(folder, 'modified/large.bin'), other)
  index.push({ name: 'ComfyUI/modified/large.bin', directory: false })
  await assert.rejects(run())
  for (const dir of [target, join(folder, 'junction'), join(folder, 'linked')])
    assert.equal(await readFile(join(dir, 'other.py'), 'utf8'), 'OK')
  assert.equal(existsSync(join(folder, 'modified/other.py')), false)
  await rm(join(folder, 'junction'))
  await run()
  assert.equal(existsSync(join(folder, 'modified/large.bin')), false)
  assert.equal(existsSync(join(engine, 'python_embeded')), false)
})

test('引擎凭据错误、关键运行库身份变化时不删除整个槽内任何文件', async t => {
  const { engine, run, ticket, home } = await engineFixture(t)
  const receipt = await readFile(ticket)
  await unlink(ticket)
  await assert.rejects(run())
  await writeFile(ticket, '{}')
  await assert.rejects(run())
  assert.ok(existsSync(join(engine, 'python_embeded/python.exe')))
  await writeFile(ticket, receipt)
  const library = join(engine, lib, 'torch_cpu.dll')
  await rename(library, library + '.previous')
  await writeFile(library, Buffer.alloc(big))
  await assert.rejects(run())
  assert.ok(existsSync(join(engine, 'ComfyUI/comfyui_version.py')))
  assert.ok(existsSync(library))
  assert.deepEqual(await readFile(ticket), receipt)
})
