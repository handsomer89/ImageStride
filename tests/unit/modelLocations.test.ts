import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { mkdir, mkdtemp, readFile, writeFile, rename, readdir, lstat, realpath, link, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, dirname, parse } from 'node:path'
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

test('迁移部分缺失与全部已有，复用目标、保存旧副本，仅迁移托管项，重启后仍区分归属', async (t) => {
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
  assert.deepEqual((await readdir(defaults.models)).sort(), ['private.jpg', b.file].sort())
  assert.equal(store.data.migration, undefined)
  const loaded = registry(profile, install)
  assert.equal(loaded.policy('models').owns(await inspectFile(join(dir, b.file), true)), false)
  assert.equal(loaded.policy('models').owns(await inspectFile(join(dir, a.file), true)), true)
  await file(next)
  await relocate(loaded, 'models', next, true, signal, rows)
  assert.deepEqual(await readFile(join(dir, a.file)), data(a.id))
  assert.deepEqual(await readdir(next), [a.file])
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
  assert.deepEqual(await readdir(defaults.diffusion), [a.file])
  assert.equal(store.paths.models, defaults.models)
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

test('自选目录中原地改写的千问权重不再允许清理，同目录里另一份托管模型仍可按项清理', async (t) => {
  const { dir, defaults, store, file, signal } = await fixture(t)
  await file(defaults.diffusion, a)
  await file(defaults.diffusion, b)
  await relocate(store, 'diffusion', dir, true, signal, rows)
  const user = Buffer.alloc(a.bytes, 7)
  const path = join(dir, a.file)
  await writeFile(path, user)
  const weights = weightService({ directory: dir, policy: store.policy('diffusion') }, rows)
  await weights.scan()
  await assert.rejects(weights.remove(a.id, 'file', () => true, assert.fail), /管理|只读/)
  assert.deepEqual(await readFile(path), user)
  await weights.remove(b.id, 'file', () => true, () => {})
  assert.deepEqual(await readdir(dir), [a.file])
  await weights.close()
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
