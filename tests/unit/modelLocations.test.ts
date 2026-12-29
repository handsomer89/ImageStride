import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { mkdir, mkdtemp, readFile, writeFile, rename, readdir, lstat, realpath, link, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, dirname, parse } from 'node:path'
import { Readable } from 'node:stream'
import test, { type TestContext } from 'node:test'
import { registry, applyInstaller, catalogs, ownedWeights } from '../../desktop/models/locations.cjs'
import { cleanup, options } from '../../desktop/uninstall.cjs'
import { relocate, recover } from '../../desktop/models/migration.cjs'
import { locationBridge } from '../../desktop/models/location-bridge.cjs'
import { createModelStore } from '../../desktop/models/store.cjs'
import { weightService } from '../../desktop/generation/weights/service.cjs'
import { manifest } from '../../desktop/generation/catalog.cjs'
import { inspectFile, directoryAt } from '../../desktop/generation/weights/files.cjs'

const fs = createRequire(import.meta.url)('node:fs/promises')
const data = (id: string) => Buffer.from('ImageStride-test-' + id)
const rows = manifest.map((m: { id: string; file: string; folder: string }) => ({
  ...m, sources: [], bytes: data(m.id).length, sha256: createHash('sha256').update(data(m.id)).digest('hex'),
}))
const [a, b] = rows
async function fixture(t: TestContext) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'stride-move-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  const [profile, install, dir, next] = ['用户', 'app', '新位置', '另一个'].map((n) => join(root, n))
  for (const folder of [profile, install, dir, next]) await mkdir(folder)
  const store = registry(profile, install)
  const signal = new AbortController().signal
  const file = async (folder: string, row = a, bytes = data(row.id)) => {
    await mkdir(folder, { recursive: true })
    await writeFile(join(folder, row.file), bytes)
  }
  const defaults = store.paths
  const move = (target = dir, migrate = true, s = signal) => relocate(store, 'models', target, migrate, s, rows)
  return { root, profile, install, dir, next, store, signal, defaults, move, file }
}
test('安装器只为新用户采纳一次 UTF-16 路径，不处理旧版、其他账号或重置已选路径', async (t) => {
  const { profile, install, dir, next, store, defaults, file } = await fixture(t)
  const marker = (user: string, first: string) => writeFile(join(install, 'model-locations.ini'),
    '\uFEFF[models]\r\nprofile=' + user + '\r\nmodels=' + first + '\r\ndiffusion=' + next + '\r\n', 'utf16le')
  await marker(dir, dir)
  await applyInstaller(store, install)
  assert.deepEqual(store.paths, defaults)
  await marker(profile, dir)
  await file(defaults.models)
  await applyInstaller(store, install)
  assert.deepEqual(store.paths, defaults)
  assert.deepEqual(await readFile(join(defaults.models, a.file)), data(a.id))
  assert.deepEqual(await readdir(profile), ['models'])
  await rename(defaults.models, join(profile, 'backup'))
  await applyInstaller(store, install)
  assert.deepEqual(store.paths, { models: dir, diffusion: next })
  await marker(profile, '')
  const reopened = registry(profile, install)
  await applyInstaller(reopened, install)
  assert.deepEqual(reopened.paths, store.paths)
})

test('不迁移只读复用，旧文件、来源与私有文件不变；未知断点不能被覆盖', async (t) => {
  const { dir, defaults, next, store, file, move } = await fixture(t)
  await file(defaults.models)
  await file(dir, b)
  await writeFile(join(dir, '.' + a.file + '.part'), 'private')
  const { checked } = await move(dir, false)
  const local = createModelStore({ dir, policy: store.policy('models'), checked, manifest: rows,
    transport: () => assert.fail('不可联网') })
  const states = await local.list()
  assert.equal(states[0].state, 'missing')
  assert.equal(states[0].received, 0)
  assert.equal(states[1].state, 'ready')
  assert.equal(states[1].readOnly, true)
  await assert.rejects(local.remove(b.id), /管理/)
  assert.equal((await local.install([a.id]))[0].state, 'error')
  assert.equal(await readFile(join(dir, '.' + a.file + '.part'), 'utf8'), 'private')
  await local.close()
  await move(next)
  assert.deepEqual(await readdir(next), [])
  assert.deepEqual(await readFile(join(defaults.models, a.file)), data(a.id))
  assert.deepEqual(await readFile(join(dir, b.file)), data(b.id))
})

test('迁移部分缺失与全部已有，复用目标并释放托管旧副本，重启后仍区分归属', async (t) => {
  const { dir, defaults, next, store, file, move, profile, install, signal } = await fixture(t)
  await file(defaults.models)
  await file(defaults.models, b)
  await file(dir, b)
  const src = join(defaults.models, a.file)
  const ino = (await lstat(src)).ino
  const reused = (await lstat(join(dir, b.file))).ino
  await writeFile(join(defaults.models, 'private.jpg'), 'do not move')
  await move()
  assert.equal((await lstat(join(dir, a.file))).ino, ino)
  assert.equal((await lstat(join(dir, a.file))).nlink, 1)
  assert.equal((await lstat(join(dir, b.file))).ino, reused)
  await assert.rejects(lstat(src), { code: 'ENOENT' })
  assert.deepEqual(await readdir(defaults.models), ['private.jpg'])
  assert.equal(store.data.migration, undefined)
  const loaded = registry(profile, install)
  assert.equal(loaded.policy('models').owns(await inspectFile(join(dir, b.file), true)), false)
  assert.equal(loaded.policy('models').owns(await inspectFile(join(dir, a.file), true)), true)
  await file(next)
  await relocate(loaded, 'models', next, true, signal, rows)
  assert.deepEqual(await readdir(dir), [b.file])
  assert.deepEqual(await readdir(next), [a.file])
  assert.equal(loaded.policy('models').owns(await inspectFile(join(next, a.file), true)), false)
})

test('拒绝同名异内容、根目录、应用和数据目录、两类互相嵌套及链接', async (t) => {
  const { root, dir, defaults, store, install, profile, file, move } = await fixture(t)
  await file(defaults.models)
  await file(dir, a, Buffer.alloc(a.bytes))
  await assert.rejects(move(), /同名/)
  assert.deepEqual(await readFile(join(dir, a.file)), Buffer.alloc(a.bytes))
  for (const location of [parse(root).root, install, root, profile,
    join(profile, 'engines'), join(defaults.diffusion, 'foo'), join(defaults.models, 'nested'), join(install, 'new')])
    assert.throws(() => store.target('models', location))
  const redirected = join(root, 'redirect')
  await symlink(dir, redirected, 'junction')
  await assert.rejects(move(join(redirected, 'create')))
  await assert.rejects(lstat(join(dir, 'create')))
  assert.deepEqual(store.paths, defaults)
  await writeFile(join(profile, 'generation.json'), JSON.stringify({ int4Folder: dir }))
  await assert.rejects(move(dir, false), /独立/)
  assert.deepEqual(await ownedWeights(profile, install), [])
})

test('已有 ComfyUI 目录的固定权重只读复用，不在根目录制造副本，千问状态直接就绪', async (t) => {
  const { dir, defaults, store, file, signal } = await fixture(t)
  await file(defaults.diffusion)
  await file(join(dir, 'models', a.folder))
  await file(dir, b)
  const { checked } = await relocate(store, 'diffusion', dir, true, signal, rows)
  const weights = weightService({ directory: dir, policy: store.policy('diffusion'), checked,
    transport: () => assert.fail('不可联网') }, rows)
  const snapshot = await weights.scan()
  for (const component of snapshot.files.slice(0, 2)) {
    assert.equal(component.state, 'ready')
    assert.equal(component.origin, 'external')
    assert.equal(component.localBytes, undefined)
  }
  assert.deepEqual((await readdir(dir)).sort(), ['models', b.file].sort())
  assert.deepEqual(await readdir(defaults.diffusion), [])
  assert.equal(store.paths.models, defaults.models)
  await weights.close()
})

test('迁回默认目录仍读取校验通过的 ComfyUI 子目录，清理旧托管副本后可直接使用', async t => {
  const { dir, defaults, store, file, signal } = await fixture(t)
  const home = defaults.diffusion
  await file(home)
  await relocate(store, 'diffusion', dir, true, signal, rows)
  await file(join(home, a.folder))
  const { checked } = await relocate(store, 'diffusion', home, true, signal, rows)
  const weights = weightService({ directory: home, policy: store.policy('diffusion'), checked }, rows)
  const [item] = (await weights.scan()).files
  assert.equal(item.origin, 'external')
  assert.equal(item.state, 'ready')
  assert.deepEqual(await readdir(dir), [])
  assert.deepEqual(await readdir(home), [a.folder])
  await assert.rejects(weights.remove(a.id, 'file', assert.fail, assert.fail), /只读/)
  await weights.close()
})

test('不迁移后可推理的自备视觉和千问文件，在设置清理和勾选模型卸载后仍全部保留', async (t) => {
  const { profile, install, dir, next, store, root, file } = await fixture(t)
  const original = { ...catalogs }
  t.after(() => { Object.assign(catalogs, original) })
  const vision = catalogs.models.slice(0, 2).map(row => ({
    ...row, sources: [], bytes: data(row.id).length, sha256: createHash('sha256').update(data(row.id)).digest('hex'),
  }))
  Object.assign(catalogs, { models: vision, diffusion: rows })
  const [privateVision, imported] = vision
  const protectedFiles = new Map<string, Buffer>()
  for (const folder of [dir, next]) protectedFiles.set(join(folder, '私人照片.jpg'), data('photo'))
  protectedFiles.set(join(dir, privateVision.file), data(privateVision.id))
  for (const row of rows) {
    const parent = row.id === 'turbo' ? next : join(next, 'models', row.folder)
    protectedFiles.set(join(parent, row.file), data(row.id))
  }
  for (const [path, contents] of protectedFiles) {
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, contents, { flag: 'wx' })
  }
  const selected = [dir, next]
  const bridge = locationBridge({
    locations: store,
    dialog: { showOpenDialog: () => ({ filePaths: [selected.shift()] }) },
    models: { releaseBeforeGeneration() {}, reload() {}, handlers: {} },
    generation: { release() {}, reload() {}, handlers: {} },
  })
  for (const kind of ['models', 'diffusion']) {
    await bridge.handlers.modelPickLocation(kind)
    await bridge.handlers.modelChangeLocation(kind, false)
  }
  const opened = registry(profile, install)
  assert.deepEqual(opened.paths, { models: dir, diffusion: next })
  assert.deepEqual(opened.data.owned, [])
  const offline = () => assert.fail('不可联网')
  const local = createModelStore({ dir, policy: opened.policy('models'), manifest: vision, transport: offline })
  const weights = weightService({ directory: next, policy: opened.policy('diffusion'), transport: offline }, rows)
  assert.equal(await local.path(privateVision.id), join(dir, privateVision.file))
  assert.equal((await weights.resolve('turbo')).diffusion, join(next, a.file))
  await weights.resolve('turbo4')
  await assert.rejects(local.remove(privateVision.id), /管理/)
  for (const row of rows) await assert.rejects(weights.remove(row.id, 'file', assert.fail, assert.fail), /只读/)
  await file(root, imported)
  assert.equal((await local.importFile(imported.id, join(root, imported.file))).state, 'ready')
  await local.close()
  await weights.close()
  const choices = options(['ImageStride.exe', '--imagestride-uninstall=010'], '2052')
  assert.equal(await cleanup({ profile, install, choices, confirm: assert.fail }), true)
  await assert.rejects(lstat(join(dir, imported.file)), { code: 'ENOENT' })
  assert.deepEqual(await readFile(join(root, imported.file)), data(imported.id))
  for (const [path, contents] of protectedFiles) assert.deepEqual(await readFile(path), contents)
})

test('托管千问文件损坏可确认清理，已被替换的无归属文件只读，不再为删除通读权重', async (t) => {
  const { dir, defaults, store, file, signal } = await fixture(t)
  await file(defaults.diffusion, a)
  await file(defaults.diffusion, b)
  await relocate(store, 'diffusion', dir, true, signal, rows)
  const path = join(dir, a.file)
  const privateCopy = join(dir, b.file)
  await rename(privateCopy, privateCopy + '.bak')
  await writeFile(privateCopy, data(b.id))
  const weights = weightService({ directory: dir, policy: store.policy('diffusion') }, rows)
  // Record a corrupt managed file after the write because Wine can change
  // the creation timestamp when its contents change.
  await writeFile(path, Buffer.alloc(a.bytes, 7))
  store.policy('diffusion').record(path, await lstat(path, { bigint: true }))
  await weights.scan()
  await assert.rejects(weights.remove(b.id, 'file', () => true, assert.fail), /只读/)
  await weights.remove(a.id, 'file', () => false, assert.fail)
  const opened = t.mock.method(fs, 'open', assert.fail)
  await weights.remove(a.id, 'file', () => true, () => {})
  opened.mock.restore()
  await assert.rejects(lstat(path), { code: 'ENOENT' })
  assert.deepEqual(await readFile(privateCopy), data(b.id))
  await weights.close()
})

test('默认模型可原位修复、移除或重新下载，错误导入与下载中途被替换时保留旧文件', async (t) => {
  const { defaults, store, file, next } = await fixture(t)
  const dir = defaults.models
  const source = join(next, a.file)
  const dest = join(dir, a.file)
  const damaged = Buffer.alloc(a.bytes)
  await file(dir, a, damaged)
  await file(next, a, damaged)
  let race = false
  const events: { broken?: boolean }[] = []
  const local = createModelStore({ dir, policy: store.policy('models'),
    onEvent: (event: { broken?: boolean }) => events.push(event),
    manifest: [{ ...a, sources: [{ url: 'https://www.modelscope.cn/models/example/data', label: 'local' }] }],
    transport: async () => {
      if (race) await writeFile(dest, 'replaced')
      return { status: 200, headers: {}, body: Readable.from([data(a.id)]) }
    },
  })
  assert.equal((await local.list())[0].broken, true)
  await assert.rejects(local.importFile(a.id, source), /校验/)
  assert.equal(events.at(-1)?.broken, true)
  assert.deepEqual(await readFile(dest), damaged)
  await file(next)
  const readers = t.mock.method(fs, 'open')
  assert.equal((await local.importFile(a.id, source)).state, 'ready')
  await local.path(a.id)
  assert.equal(readers.mock.calls.filter(c => c.arguments[1] === 'r').length, 1)
  readers.mock.restore()
  assert.deepEqual(await readFile(dest), data(a.id))
  await file(dir, a, damaged)
  assert.equal((await local.install([a.id]))[0].state, 'ready')
  await file(dir, a, damaged)
  race = true
  assert.equal((await local.install([a.id]))[0].state, 'error')
  assert.equal(await readFile(dest, 'utf8'), 'replaced')
  await local.remove(a.id)
  assert.deepEqual(await readdir(dir), [])
  await local.close()
})

test('视觉模型确认移除时保留被替换的成品和新出现的断点，异常断点不阻塞独立修复', async t => {
  const { defaults, store, file, next } = await fixture(t)
  const dir = defaults.models
  const dest = join(dir, a.file)
  const part = join(dir, '.' + a.file + '.part')
  await file(dir, a, Buffer.from('damaged'))
  const local = createModelStore({ dir, policy: store.policy('models'), manifest: rows })
  await assert.rejects(local.remove(a.id, async () => {
    await rename(dest, dest + '.backup')
    await writeFile(dest, 'replacement')
    await writeFile(part, 'private')
    return true
  }), /同名/)
  assert.equal(await readFile(dest, 'utf8'), 'replacement')
  assert.equal(await readFile(part, 'utf8'), 'private')
  await rename(part, part + '.backup')
  await mkdir(part)
  await file(next)
  assert.equal((await local.list())[0].broken, true)
  assert.equal((await local.importFile(a.id, join(next, a.file))).state, 'ready')
  assert.deepEqual(store.data.publishing, [])
  assert.deepEqual(await readFile(dest), data(a.id))
  await local.remove(a.id, () => true)
  assert.equal((await lstat(part)).isDirectory(), true)
  await assert.rejects(lstat(dest), { code: 'ENOENT' })
  await local.close()
})

test('修复后同名成品被换成相同内容的另一份文件，也不授予托管凭据', async t => {
  const { dir, store, file, next, move } = await fixture(t)
  await move(dir, false)
  const dest = join(dir, a.file)
  await file(dir, a, Buffer.from('damaged'))
  await file(next)
  const policy = store.policy('models')
  policy.record(dest, await lstat(dest, { bigint: true }))
  const local = createModelStore({ dir, policy, manifest: rows })
  const replace = fs.rename
  const swap = t.mock.method(fs, 'rename', async (from: string, to: string) => {
    await replace(from, to)
    if (to === dest) {
      await replace(dest, dest + '.saved')
      await writeFile(dest, data(a.id))
    }
  })
  await assert.rejects(local.importFile(a.id, join(next, a.file)), /同名/)
  swap.mock.restore()
  assert.equal(policy.owns(await inspectFile(dest, true)), false)
  assert.equal((await local.list())[0].readOnly, true)
  assert.deepEqual(await readFile(dest), data(a.id))
  await local.close()
})

test('自选目录写入断点凭据时磁盘已满，不遗留无法续传的空文件，稍后可直接重试', async t => {
  const { dir, store, move } = await fixture(t)
  await move(dir, false)
  const policy = store.policy('models')
  const local = createModelStore({ dir, policy,
    manifest: [{ ...a, sources: [{ url: 'https://www.modelscope.cn/models/example/data', label: 'local' }] }],
    transport: async () => ({ status: 200, headers: {}, body: Readable.from([data(a.id)]) }),
  })
  const full = t.mock.method(policy, 'record', () => { throw Object.assign(Error(), { code: 'ENOSPC' }) })
  assert.match((await local.install([a.id]))[0].error, /空间/)
  assert.deepEqual(await readdir(dir), [])
  full.mock.restore()
  assert.equal((await local.install([a.id]))[0].state, 'ready')
  await local.close()
})

async function upgradeFixture(t: TestContext) {
  const f = await fixture(t)
  const previous = catalogs.diffusion
  catalogs.diffusion = rows
  t.after(() => { catalogs.diffusion = previous })
  const config = join(f.profile, 'generation.json')
  const library = join(f.dir, 'models')
  const preferences = (external: string) => writeFile(config, JSON.stringify({ external, variant: 'standard' }))
  const start = async () => {
    const current = registry(f.profile, f.install)
    await current.upgrade()
    return current
  }
  const open = (current: ReturnType<typeof registry>) => weightService({
    directory: current.paths.diffusion, fallback: current.fallback, policy: current.policy('diffusion'),
    transport: () => assert.fail('不可联网'),
  }, rows)
  return { ...f, library, start, open, preferences }
}

test('升级完整旧库时直接使用已有权重，显式切回默认并选择不迁移后不再读取旧配置', async t => {
  const { library, file, defaults, preferences, start, open, signal } = await upgradeFixture(t)
  assert.deepEqual((await start()).paths, defaults)
  await preferences(library)
  for (const row of rows) await file(join(library, row.folder), row)
  const current = await start()
  assert.deepEqual(current.paths, { ...defaults, diffusion: library })
  assert.deepEqual(current.data.owned, [])
  const weights = open(current)
  assert.equal((await weights.resolve()).diffusion, join(library, a.folder, a.file))
  await assert.rejects(weights.remove(a.id, 'file', assert.fail, assert.fail), /只读/)
  await weights.close()
  await relocate(current, 'diffusion', defaults.diffusion, false, signal)
  const restarted = await start()
  assert.deepEqual(restarted.paths, defaults)
  assert.equal(restarted.fallback, undefined)
  assert.deepEqual(await readdir(defaults.diffusion), [])
  assert.deepEqual(await readFile(join(library, a.folder, a.file)), data(a.id))
})

test('升级混合库后保留默认组件，迁移和卸载只清理两处托管文件，重启不覆盖新位置', async t => {
  const { dir, library, file, defaults, preferences, start, open, next, signal, profile, install } = await upgradeFixture(t)
  const text = rows.find(row => row.id === 'text')
  const vae = rows.find(row => row.id === 'vae')
  await preferences(dir)
  await file(join(library, a.folder))
  const shared = join(library, a.folder, a.file)
  await file(defaults.diffusion, text)
  await file(defaults.diffusion, vae)
  const first = await start()
  assert.equal(first.paths.diffusion, library)
  assert.deepEqual(await readdir(library), [a.folder])
  const current = await start()
  const service = open(current)
  assert.deepEqual(await service.resolve(), {
    diffusion: shared, textEncoder: join(defaults.diffusion, text.file), vae: join(defaults.diffusion, vae.file),
  })
  await service.close()
  await file(library, b)
  const managed = join(library, b.file)
  current.policy('diffusion').record(managed, await lstat(managed, { bigint: true }))
  await file(next, vae) // Existing private copy must never acquire an ownership receipt.
  const locked = join(defaults.diffusion, text.file)
  const unlink = fs.unlink
  const busy = t.mock.method(fs, 'unlink', async (name: string) => {
    if (name === locked) throw Object.assign(Error(), { code: 'EBUSY' })
    return unlink(name)
  })
  assert.equal((await relocate(current, 'diffusion', next, true, signal)).retained, true)
  busy.mock.restore()
  const restarted = registry(profile, install)
  await recover(restarted)
  await restarted.upgrade()
  assert.equal(restarted.paths.diffusion, next)
  assert.equal(restarted.fallback, undefined)
  assert.deepEqual(await readdir(defaults.diffusion), [])
  assert.deepEqual((await readdir(next)).sort(), [b.file, text.file, vae.file].sort())
  await cleanup({ profile, install, choices: { models: true }, confirm: assert.fail })
  assert.deepEqual(await readdir(next), [vae.file])
  assert.deepEqual(await readFile(shared), data(a.id))
})

test('升级时旧盘离线或只读可恢复，危险路径不接管', async t => {
  const { dir, library, file, defaults, preferences, start, open, next, install } = await upgradeFixture(t)
  for (const unsafe of [parse(dir).root, install, defaults.models, defaults.diffusion]) {
    await preferences(unsafe)
    const current = await start()
    assert.deepEqual(current.paths, defaults)
    assert.equal(current.fallback, undefined)
    assert.equal(current.target('diffusion', next), next)
  }
  await preferences(library)
  const offline = await start()
  assert.deepEqual(offline.paths, defaults)
  await file(join(library, a.folder))
  const access = t.mock.method(fs, 'access', async () => { throw Object.assign(Error(), { code: 'EACCES' }) })
  const readonly = await start()
  assert.deepEqual(readonly.paths, defaults)
  const weights = open(readonly)
  assert.equal((await weights.scan()).files[0].origin, 'external')
  await weights.close()
  access.mock.restore()
  assert.equal((await start()).paths.diffusion, library)
})

test('既有 ComfyUI 关联可选作千问主目录，嵌套权重跨中断恢复不归应用所有', async t => {
  const { dir, defaults, store, file, profile, install, signal } = await fixture(t)
  const library = join(dir, 'models')
  const nested = join(library, a.folder)
  await file(nested)
  await file(defaults.diffusion)
  const src = join(defaults.diffusion, a.file)
  const dest = join(nested, a.file)
  await writeFile(join(profile, 'generation.json'), JSON.stringify({ external: library }))
  assert.equal(store.target('diffusion', library), library)
  assert.throws(() => store.target('models', library))
  assert.throws(() => store.target('diffusion', nested))
  const unlink = fs.unlink
  const locked = t.mock.method(fs, 'unlink', async (name: string) => {
    if (name === src) throw Object.assign(Error(), { code: 'EBUSY' })
    return unlink(name)
  })
  const copied = t.mock.method(fs, 'copyFile', assert.fail)
  const { retained } = await relocate(store, 'diffusion', dir, true, signal, rows)
  assert.equal(retained, true)
  assert.equal(copied.mock.callCount(), 0)
  assert.deepEqual(store.data.owned, [])
  locked.mock.restore()
  await recover(registry(profile, install), { diffusion: rows })
  assert.deepEqual(await readdir(defaults.diffusion), [])
  assert.deepEqual(await readFile(dest), data(a.id))
})

test('复用已有目标时，提交前中断和目标被替换均保留旧副本与目标', async t => {
  const { dir, defaults, store, file, profile, install, move } = await fixture(t)
  await file(defaults.models)
  await file(dir)
  const src = join(defaults.models, a.file)
  const dest = join(dir, a.file)
  const original = store.save
  const block = t.mock.method(store, 'save', patch => {
    if (patch.paths) throw Error('interrupted')
    original(patch)
  })
  await assert.rejects(move(), /interrupted/)
  assert.deepEqual(await readFile(src), data(a.id))
  assert.deepEqual(await readFile(dest), data(a.id))
  block.mock.restore()
  const unlink = fs.unlink
  const busy = t.mock.method(fs, 'unlink', async name => {
    if (name === src) throw Error('busy')
    return unlink(name)
  })
  assert.ok((await move()).retained)
  busy.mock.restore()
  await writeFile(dest, 'private')
  await recover(registry(profile, install), { models: rows })
  assert.deepEqual(await readFile(src), data(a.id))
  assert.equal(await readFile(dest, 'utf8'), 'private')
})

test('只在勾选模型时清理有凭据的视觉和千问断点，旧位置和目标中的私人同名文件不动', async t => {
  const { dir, next, defaults, store, file, profile, install } = await fixture(t)
  const previous = { ...catalogs }
  t.after(() => { Object.assign(catalogs, previous) })
  Object.assign(catalogs, { models: rows, diffusion: rows })
  const part = (row = a) => '.' + row.file + '.part'
  const paths = { models: dir, diffusion: next }
  const keep = []
  for (const kind of ['models', 'diffusion'] as const) {
    for (const folder of [defaults[kind], paths[kind]]) {
      await mkdir(folder, { recursive: true })
      const name = join(folder, part())
      await writeFile(name, 'partial')
      store.policy(kind, folder).record(name, await lstat(name, { bigint: true }))
      const other = join(folder, part(b))
      await writeFile(other, 'private')
      keep.push(other)
    }
  }
  store.save({ paths })
  const replaced = join(dir, part())
  await rename(replaced, replaced + '.bak')
  await writeFile(replaced, 'private')
  keep.push(replaced)
  const run = (flags: string) => cleanup({ profile, install,
    choices: options(['ImageStride.exe', '--imagestride-uninstall=' + flags], '2052'), confirm: assert.fail })
  await run('100')
  assert.equal((await ownedWeights(profile, install)).filter(r => r.partial).length, 3)
  assert.ok(await run('010'))
  for (const root of [defaults.models, defaults.diffusion, next])
    await assert.rejects(lstat(join(root, part())), { code: 'ENOENT' })
  for (const name of keep) assert.equal(await readFile(name, 'utf8'), 'private')
})

test('真实下载中断后，默认目录断点有创建凭据，只有模型清理会移除它', async t => {
  const { profile, install, defaults, store } = await fixture(t)
  const dir = defaults.models
  const previous = catalogs.models
  t.after(() => { catalogs.models = previous })
  catalogs.models = [a]
  const local = createModelStore({ dir, policy: store.policy('models'),
    manifest: [{ ...a, sources: [{ url: 'https://www.modelscope.cn/models/example/data', label: 'local' }] }],
    transport: async () => ({ status: 200, headers: {}, body: Readable.from([Buffer.from('prefix')]) }),
  })
  const [state] = await local.install([a.id])
  assert.equal(state.state, 'error')
  assert.equal(state.received, 6)
  await local.close()
  const path = join(dir, '.' + a.file + '.part')
  const run = (flags: string) => cleanup({ profile, install, confirm: assert.fail,
    choices: options(['ImageStride.exe', '--imagestride-uninstall=' + flags], '2052') })
  await run('100')
  assert.equal(await readFile(path, 'utf8'), 'prefix')
  assert.ok(await run('010'))
  await assert.rejects(lstat(path), { code: 'ENOENT' })
})

test('强制 EXDEV 复制后校验，磁盘不足不提交，取消后可重试', async (t) => {
  const { dir, defaults, store, file, move } = await fixture(t)
  await file(defaults.models)
  const nativeLink = fs.link
  t.mock.method(fs, 'link', async (src: string, dest: string) => {
    if (dirname(src) === defaults.models) throw Object.assign(Error(), { code: 'EXDEV' })
    await nativeLink(src, dest)
  })
  const full = t.mock.method(fs, 'statfs', () => Promise.resolve({ bavail: 0, bsize: 1 }))
  await assert.rejects(move(), /空间不足/)
  full.mock.restore()
  const controller = new AbortController()
  const original = fs.link
  const abort = t.mock.method(fs, 'link', async (src: string, dest: string) => {
    if (dirname(src) === dir) controller.abort()
    return original(src, dest)
  })
  await assert.rejects(move(dir, true, controller.signal), { name: 'AbortError' })
  abort.mock.restore()
  assert.deepEqual(await readdir(dir), [])
  assert.deepEqual(store.paths, defaults)
  assert.deepEqual(await readFile(join(defaults.models, a.file)), data(a.id))
  await move()
  assert.deepEqual(await readFile(join(dir, a.file)), data(a.id))
  assert.deepEqual(await readdir(defaults.models), [])
})

test('进程中断留下的双链接按原子提交方向恢复，后续替换的用户文件不受影响', async (t) => {
  const { dir, defaults, store, file, profile, install } = await fixture(t)
  const from = defaults.models
  await file(from)
  const src = join(from, a.file)
  const dest = join(dir, a.file)
  const move = { file: a.file, source: (await inspectFile(src, true)).stamp }
  const tx = { kind: 'models', from, to: dir, origin: await directoryAt(from), target: await directoryAt(dir), moves: [move] }
  store.save({ migration: tx })
  await link(src, dest)
  await recover(registry(profile, install), { models: rows })
  assert.deepEqual(await readdir(dir), [])
  const fresh = registry(profile, install)
  await link(src, dest)
  fresh.save({ paths: { ...defaults, models: dir }, migration: { ...tx, committed: true } })
  await recover(registry(profile, install), { models: rows })
  assert.deepEqual(await readdir(from), [])
  assert.deepEqual(await readFile(dest), data(a.id))
  await file(from, a, Buffer.alloc(a.bytes))
  const last = registry(profile, install)
  last.save({ migration: { ...tx, committed: true } })
  await recover(registry(profile, install), { models: rows })
  assert.deepEqual(await readFile(src), Buffer.alloc(a.bytes))
})

test('只接受系统选中的目录，阻止推理、下载和生成期间切换，释放后再提交，支持取消', async (t) => {
  const { dir, defaults, store } = await fixture(t)
  let released = 0
  const wait = Promise.withResolvers<void>()
  const models = { busy: false, releaseBeforeGeneration: () => { released++; return wait.promise },
    reload: () => {}, handlers: { inference: () => wait.promise } }
  const generation = { busy: false, handlers: {} }
  const { handlers } = locationBridge({ locations: store, models, generation,
    dialog: { showOpenDialog: () => ({ filePaths: [dir] }) } })
  await assert.rejects(handlers.modelChangeLocation('models', dir), /选择/)
  const pick = () => handlers.modelPickLocation('models')
  for (const owner of [generation, models]) {
    owner.busy = true
    await assert.rejects(pick(), /等待/)
    owner.busy = false
  }
  await pick()
  const active = handlers.modelChangeLocation('models', true)
  await assert.rejects(handlers.inference(), /等待/)
  handlers.modelCancelLocation()
  wait.resolve()
  assert.deepEqual(await active, defaults)
  assert.equal(released, 1)
  await pick()
  assert.equal((await handlers.modelChangeLocation('models', false)).models, dir)
  assert.equal(released, 2)
})

test('同盘旧文件被占用时保留恢复记录，解锁后只清理已核验的同一份文件', async (t) => {
  const { defaults, file, move, dir, store, profile, install } = await fixture(t)
  await file(defaults.models)
  const src = join(defaults.models, a.file)
  const unlink = fs.unlink
  const busy = t.mock.method(fs, 'unlink', async (path: string) => {
    if (path === src) throw Object.assign(Error(), { code: 'EBUSY' })
    await unlink(path)
  })
  assert.ok((await move()).retained)
  assert.ok(store.data.migration.committed)
  assert.equal((await lstat(src)).nlink, 2)
  busy.mock.restore()
  const reopened = registry(profile, install)
  await recover(reopened, { models: rows })
  assert.equal(reopened.data.migration, undefined)
  assert.deepEqual(await readdir(defaults.models), [])
  assert.equal((await lstat(join(dir, a.file))).nlink, 1)
})

test('导入和发布恢复核对来源与身份，旧目录卸载凭据不会将复用文件记成托管', async (t) => {
  const { dir, next, file, move, store, profile, install } = await fixture(t)
  await move(dir, false)
  await file(next)
  const policy = store.policy('models')
  const local = createModelStore({ dir, policy, manifest: rows })
  const prior = join(dir, '.' + a.file + '.part')
  await writeFile(prior, 'known partial')
  policy.record(prior, await lstat(prior, { bigint: true }))
  const ready = await local.importFile(a.id, join(next, a.file))
  assert.equal(ready.state, 'ready')
  assert.equal(ready.readOnly, undefined)
  assert.deepEqual(store.data.publishing, [])
  assert.ok(policy.owns(await inspectFile(join(dir, a.file), true)))
  const staged = join(dir, '.' + b.file + '.part')
  const dest = join(dir, b.file)
  await writeFile(staged, data(b.id))
  policy.reserve(dest, staged, await lstat(staged, { bigint: true }))
  await link(staged, dest)
  await local.close()
  const reopened = registry(profile, install)
  await recover(reopened, { models: rows })
  assert.deepEqual(reopened.data.publishing, [])
  assert.deepEqual((await readdir(dir)).sort(), [a.file, b.file].sort())
  assert.ok(reopened.policy('models').owns(await inspectFile(dest, true)))
})

test('损坏的目录设置不阻塞编辑，保留原文件，确认新位置时备份异常数据', async (t) => {
  const { profile, install, dir, defaults, signal } = await fixture(t)
  const config = join(profile, 'model-locations.json')
  await writeFile(config, 'truncated')
  assert.throws(() => registry(profile, install))
  const store = registry(profile, install, true)
  assert.equal(store.damaged, true)
  assert.deepEqual(store.paths, defaults)
  assert.equal(await readFile(config, 'utf8'), 'truncated')
  await relocate(store, 'models', dir, false, signal, rows)
  const backup = (await readdir(profile)).find((name) => name.endsWith('.bak'))
  assert.ok(backup)
  assert.equal(await readFile(join(profile, backup), 'utf8'), 'truncated')
  assert.equal(registry(profile, install).paths.models, dir)
})

test('在最后提交前出现的私人文件不会被移除，已准备的其他项目全部回退', async (t) => {
  const { defaults, file, move, dir, store } = await fixture(t)
  await file(defaults.models)
  await file(defaults.models, b)
  const nativeLink = fs.link
  t.mock.method(fs, 'link', async (src: string, dest: string) => {
    if (dest === join(dir, b.file)) await writeFile(dest, 'mine')
    return nativeLink(src, dest)
  })
  await assert.rejects(move(), { code: 'EEXIST' })
  assert.deepEqual(store.paths, defaults)
  assert.equal(await readFile(join(dir, b.file), 'utf8'), 'mine')
  assert.deepEqual(await readdir(dir), [b.file])
  for (const row of [a, b]) {
    assert.equal((await lstat(join(defaults.models, row.file))).nlink, 1)
    assert.deepEqual(await readFile(join(defaults.models, row.file)), data(row.id))
  }
})

test('全新分层安装与旧配置分流，模型独立，缓存或引擎重定向时回退', async t => {
  const { storageLayout } = await import('../../desktop/storage.cjs')
  const { root, profile, dir, next, defaults, file } = await fixture(t)
  const install = join(dir, 'app')
  await mkdir(install)
  const layout = await storageLayout(profile, install, true)
  assert.deepEqual(layout, { root: dir, cache: join(dir, 'cache') })
  const fresh = registry(profile, install, false, layout)
  await applyInstaller(fresh, install)
  assert.deepEqual(fresh.paths, { models: join(dir, 'models'), diffusion: join(dir, 'diffusion') })
  assert.equal(fresh.policy('models').custom, true)
  for (const name of ['cache', 'engines', 'app'])
    assert.throws(() => fresh.target('models', join(dir, name, 'nested')), /独立/)
  const other = join(root, 'other-profile')
  await mkdir(other)
  await rename(fresh.paths.models, join(dir, 'saved-models'))
  await symlink(next, fresh.paths.models, 'junction')
  const fallback = registry(other, install, true, layout)
  await applyInstaller(fallback, install)
  assert.deepEqual(fallback.paths, { models: join(other, 'models'), diffusion: fresh.paths.diffusion })
  await rm(fresh.paths.models)
  await rename(join(dir, 'saved-models'), fresh.paths.models)
  const original = join(root, 'previous')
  await mkdir(original)
  await writeFile(join(original, 'library.sqlite3'), 'keep')
  const upgrade = registry(original, install, true, layout)
  await applyInstaller(upgrade, install)
  assert.equal(upgrade.paths.models, join(original, 'models'))
  assert.equal(upgrade.paths.diffusion, join(original, 'diffusion'))
  assert.deepEqual((await storageLayout(profile, install, false)).root, profile)
  await rename(layout.cache, join(dir, 'saved'))
  await symlink(next, layout.cache, 'junction')
  assert.equal((await storageLayout(profile, install, true)).root, profile)
  assert.deepEqual(await readdir(next), [])
  await file(defaults.models)
  assert.deepEqual(registry(profile, install, true, layout).paths, fresh.paths)
})

test('升级时采用 ComfyUI 主目录，内部独立 INT4 子目录仍可只读使用', async t => {
  const { library, dir, profile, file, start } = await upgradeFixture(t)
  const int4Folder = join(library, 'extra', 'int4')
  const row = rows.find(r => r.id === 'turbo4')
  await file(join(library, a.folder))
  await file(int4Folder, row)
  await writeFile(join(profile, 'generation.json'), JSON.stringify({ external: dir, int4Folder }))
  const store = await start()
  assert.equal(store.paths.diffusion, library)
  store.checkLibrary(int4Folder)
  const service = weightService({ directory: library, policy: store.policy('diffusion'), int4Folder }, rows)
  await service.scan()
  assert.equal(service.snapshot().int4Folder, int4Folder)
  assert.equal(service.snapshot().files.find(f => f.id === row.id).source, 'INT4 文件夹')
  await service.close()
  await cleanup({ profile, install: store.install, choices: { models: true } })
  assert.deepEqual(await readFile(join(int4Folder, row.file)), data(row.id))
})
