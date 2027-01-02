import { spawnSync } from 'node:child_process'
import { lock } from '../../desktop/projects/format.cjs'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { chmod, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test, { type TestContext } from 'node:test'
import { PNG } from 'pngjs'
import { expandTransfer } from '../../desktop/asset-fields.mjs'
import { adopt } from '../../desktop/generation/service.cjs'
import { openLibrary } from '../../desktop/library.cjs'
import { openWorkspace } from '../../desktop/projects/workspace.cjs'
import { parseCube } from '../../src/engine/lut.ts'
import { createAssetSession } from '../../src/platform/assets.ts'
import { chooseOriginal } from '../fixtures/relocation.ts'

const raw = { rawExtensions: [] }
const digest = (data: Uint8Array) => createHash('sha256').update(data).digest('hex')
const image = (red: number) => PNG.sync.write({ width: 1, height: 1, data: Buffer.from([red, 13, 43, 170]) })
const original = image(21), generated = image(67), master = image(123), preview = image(200)
const thumb = 'data:image/png;base64,' + preview.toString('base64')
const privateLut = parseCube('LUT_3D_SIZE 2\n0 0 0\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1', 'sea.cube')
const presets = [{ name: '个人配方', values: { exposure: 0.1 }, lut: privateLut,
  preview: { before: thumb, after: thumb } }]

function query(file: string, sql: string) {
  const db = new DatabaseSync(file, { readOnly: true })
  try { return db.prepare(sql).all() } finally { db.close() }
}

async function fixture(t: TestContext) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'stride-docs-')))
  const [profile, second, docs, folder] = ['profile', 'second', '文档', '相册'].map(name => join(base, name))
  for (const dir of [profile, second, docs, folder]) await mkdir(dir)
  const file = join(folder, '海边.png')
  await writeFile(file, original)
  const index = join(profile, 'library.sqlite3')
  const active = new Set<ReturnType<typeof openWorkspace>>()
  function open(user = profile, decoder = raw) {
    const ws = openWorkspace({ profile: user, install: join(base, 'app'), root: user, documents: docs, windows: false }, decoder)
    active.add(ws)
    return ws
  }
  async function close(ws: ReturnType<typeof openWorkspace>) {
    if (active.delete(ws)) await ws.close()
  }
  t.after(async () => {
    for (const ws of active) await close(ws)
    await rm(base, { recursive: true, force: true })
  })

  async function seed(version = 2) {
    const old = openLibrary(index, raw)
    try {
      const [a] = await old.scan([file])
      const b = await adopt(profile, generated, old)
      await old.read(a.id)
      await old.read(b.id)
      const ref = await old.storeLayerMaster(master)
      const first = { ...a, thumb, favorite: true, label: 'red', exported: true,
        edit: { layers: [{ kind: 'image', src: thumb, master: ref, visible: false }],
          semantic: { map: { payload: 'mask' }, layers: [{ custom: { payload: 'brush' } }] } } }
      const copy = { ...first, id: old.copy(a.id), copyOf: a.id, name: '副本.png', exported: false,
        edit: { values: { exposure: 0.4 }, lut: { data: 'project-LUT' } } }
      const art = { ...b, thumb, edit: { background: { matte: { payload: 'matte' },
        image: { payload: thumb, master: ref } } } }
      const packet = { active: 'a', presets, presetEdition: 2, projects: [
        { id: 'a', name: '相册', photos: [first, copy], current: copy.id },
        { id: 'b', name: '创作', photos: [art], current: art.id, trashed: true },
      ] }
      if (version === 1) old.save(packet)
      else await old.saveDelta({ deltaV2: true, full: true, packet })
      return { old: old.load(), a, b, copy, ref, png: old.original(b.id) }
    } finally { await old.close() }
  }
  return { base, profile, second, file, folder, index, open, close, seed }
}

test('旧库拆出多个项目后原片离线仍保留编辑和缩略图，母版、生成图和个人预设可分别恢复', async t => {
  const { base, file, index, open, close, seed } = await fixture(t)
  const { old, a, b, copy, ref, png } = await seed()
  const moved = join(base, a.name)
  await rename(file, moved)
  const ws = open()
  assert.ok(ws.info().legacy)
  const startup = ws.loadTransfer('workspace')
  assert.equal(startup.active, '')
  assert.deepEqual(startup.projects.map(p => p.summary.count), [2, 1])
  assert.ok(startup.projects.every(p => p.photos.length === 0))
  await ws.openLegacy('a')
  const snapshot = await ws.split([{ id: 'b', edited: 1, exported: 0 }])
  assert.equal(snapshot.active, 'a')
  assert.ok(snapshot.projectFiles.archive && !snapshot.projectFiles.legacy)
  assert.deepEqual(snapshot.projects[1].photos, [])
  assert.equal(snapshot.projects[1].summary.edited, 1)
  assert.ok(snapshot.projects[1].trashed)
  assert.deepEqual(ws.thumbnail(snapshot.projects[1].summary.cover).data, preview)
  assert.deepEqual(expandTransfer(ws.loadTransfer()).projects[0], old.projects[0])
  assert.equal(ws.originalAvailable(a.id), false)
  await assert.rejects(ws.read(copy.id))
  const one = ws.find('a').file, two = ws.find('b').file
  assert.notEqual(one, two)
  assert.equal(query(index, 'SELECT * FROM photos').length, 3)
  for (const project of [one, two]) {
    assert.equal(query(project, 'SELECT content FROM catalog_presets_v2')[0].content, '[]')
    assert.ok(query(project, 'SELECT payload FROM edit_assets').every(row => row.payload !== privateLut.data))
    assert.equal(digest(query(project, 'SELECT png FROM layer_masters_v1')[0].png as Uint8Array), ref.id)
  }
  assert.equal(query(one, 'SELECT * FROM project_png_v1').length, 0)
  assert.equal(digest(query(two, 'SELECT png FROM project_png_v1')[0].png as Uint8Array), digest(generated))
  const result = await ws.relocate(a.id, chooseOriginal(moved))
  assert.equal(result.status, 'ok', result.message)
  assert.equal(result.photos, 2)
  assert.deepEqual(await ws.read(copy.id), original)
  assert.throws(() => ws.update('b', 'forget'))
  await rename(png, png + '.offline')
  ws.update('b', 'trash', false)
  await ws.open(two, ws.find('b'))
  assert.deepEqual(expandTransfer(ws.loadTransfer()).projects[1].photos, old.projects[1].photos)
  assert.equal(digest(await ws.read(b.id)), digest(generated))
  assert.equal(digest(await ws.loadLayerMaster(ref.id)), digest(master))
  await rename(one, one + '.offline')
  assert.throws(() => ws.release())
  assert.equal(query(index, 'SELECT * FROM photos').length, 3)
  await rename(one + '.offline', one)
  ws.release()
  assert.equal(ws.info().archive, false)
  await close(ws)
  for (const table of ['catalog', 'photos', 'photo_edits_v2', 'edit_assets', 'layer_masters_v1'])
    assert.equal(query(index, 'SELECT count(*) AS n FROM ' + table)[0].n, 0)
  const restarted = open()
  assert.equal(restarted.loadTransfer().active, '')
  await restarted.open(two)
  assert.deepEqual(restarted.loadTransfer().presets, presets)
  assert.equal(restarted.loadTransfer().presetEdition, 2)
  assert.equal(digest(await restarted.read(b.id)), digest(generated))
  await restarted.open(one)
  assert.deepEqual(await restarted.read(copy.id), original)
  assert.deepEqual(await readFile(png + '.offline'), generated)
})

test('旧版内联目录的字段顺序不影响项目迁移', async t => {
  const { open, seed } = await fixture(t)
  const { old } = await seed(1)
  const ws = open()
  assert.deepEqual(ws.loadTransfer().projects.map(p => p.summary.count), [2, 1])
  await ws.split([])
  await ws.open(ws.find('a').file)
  assert.deepEqual(expandTransfer(ws.loadTransfer()).projects[0], old.projects[0])
})

test('普通目录中的同名生成图按外部原片迁移，不读取或嵌入私人目录中的另一张图片', async t => {
  const { folder, profile, index, open } = await fixture(t)
  const external = join(folder, 'generated')
  await mkdir(external)
  const old = openLibrary(index, raw)
  const art = await adopt(profile, generated, old)
  const source = join(external, art.name)
  await writeFile(source, original)
  const [photo] = await old.scan([source])
  await old.read(art.id)
  await old.read(photo.id)
  await old.saveDelta({ deltaV2: true, full: true, packet: { active: 'a', presets: [], projects: [
    { id: 'a', name: '相册', current: photo.id, photos: [{ ...photo, thumb }, { ...art, thumb }] },
  ] } })
  await old.close()
  await rename(source, source + '.offline')
  const ws = open()
  await ws.upgrade()
  const file = ws.find('a').file
  assert.deepEqual(query(file, 'SELECT id FROM project_generated_v1').map(row => row.id), [art.id])
  await ws.open(file)
  assert.equal(ws.originalAvailable(photo.id), false)
  assert.deepEqual(await ws.read(art.id), generated)
  await rename(source + '.offline', source)
  assert.deepEqual(await ws.read(photo.id), original)
})

test('迁移自另一台电脑的 ImageStride 资料库仍需匹配的私人生成图', async t => {
  const { seed, open, index } = await fixture(t)
  const { b, png } = await seed()
  const db = new DatabaseSync(index)
  try {
    db.prepare('UPDATE photos SET original=? WHERE id=?').run('/old/ImageStride/generated/' + b.name, b.id)
  } finally { db.close() }
  await rename(png, png + '.offline')
  const ws = open()
  await assert.rejects(ws.upgrade())
  assert.ok(ws.info().legacy)
  await rename(png + '.offline', png)
  await ws.split()
  assert.equal(query(ws.find('b').file, 'SELECT digest FROM project_generated_v1')[0].digest, digest(generated))
})

test('第二个项目生成原片校验失败时保留旧库，重开后沿用首个已验证文件并避开用户同名文件', async t => {
  const { seed, open, close, index } = await fixture(t)
  const { png, old } = await seed()
  const ws = open()
  const folder = ws.info().directory
  const occupied = join(folder, '相册.isproject')
  await writeFile(occupied, 'user file')
  await writeFile(png, original)
  await assert.rejects(ws.split([]))
  assert.ok(ws.info().legacy)
  assert.equal(query(index, 'SELECT * FROM project_index_v1').length, 0)
  await ws.openLegacy('a')
  assert.deepEqual(expandTransfer(ws.loadTransfer()).projects, old.projects)
  await close(ws)
  const partial = join(folder, '相册 (2).isproject')
  const before = digest(await readFile(partial))
  await writeFile(png, generated)
  const retry = open()
  await retry.split([])
  assert.equal(retry.find('a').file, partial)
  assert.equal(digest(await readFile(partial)), before)
  assert.equal(await readFile(occupied, 'utf8'), 'user file')
  assert.equal((await readdir(folder)).filter(name => name.endsWith('.isproject')).length, 3)
})

test('新建失败不留空文件，可重试；生成图副本随单文件备份恢复，不带个人预设或普通原片', async t => {
  const { base, profile, second, open, close, folder, file } = await fixture(t)
  const ws = open()
  const [source] = await ws.scan([folder])
  await ws.read(source.id)
  const draft = ws.suggest(source.id)
  assert.deepEqual(draft, { name: '相册', directory: folder })
  await assert.rejects(ws.createDraft(draft.name, [{ ...source, thumb: 'invalid' }]))
  assert.deepEqual(await readdir(folder), [source.name])
  const { active } = await ws.createDraft(draft.name, [{ ...source, thumb }])
  const project = ws.find(active).file
  const adopted = await adopt(profile, generated, ws)
  const packet = ws.loadTransfer()
  packet.presets = presets
  packet.projects[0].photos.push({ ...adopted, thumb })
  await ws.saveTransfer(packet)
  const intermediate = ws.copy(adopted.id)
  const alias = ws.copy(intermediate)
  assert.equal(digest(await ws.read(alias)), digest(generated))
  const next = ws.loadTransfer()
  next.projects[0].photos[1] = { ...adopted, id: alias, copyOf: adopted.id, thumb }
  await ws.saveTransfer(next)
  await ws.discard([intermediate])
  assert.equal(digest(await ws.read(alias)), digest(generated))
  await assert.rejects(ws.saveTransfer(packet), '旧版快照不能覆盖新版')
  assert.equal((await ws.open(project)).active, active)
  const backup = join(base, '备份.isproject')
  await ws.backup(active, backup)
  await assert.rejects(ws.backup(active, project))
  await assert.rejects(ws.backup(active, backup))
  await assert.rejects(ws.open(backup), '在线原项目和同 ID 备份不可同时登记')
  assert.equal(ws.find(active).file, project)
  assert.equal(query(backup, 'SELECT * FROM project_png_v1').length, 1)
  await close(ws)
  await rename(file, file + '.offline')
  const other = open(second)
  const restored = await other.open(backup)
  assert.deepEqual(restored.presets, [])
  assert.equal(other.originalAvailable(source.id), false)
  assert.equal(digest(await other.read(alias)), digest(generated))
  assert.equal(restored.projects[0].photos[1].copyOf, adopted.id)
  assert.deepEqual(await readFile(file + '.offline'), original)
})

test('并发打开同一路径被拒，原文件移位可重新关联，移出列表仅删除索引', async t => {
  const { base, open, close, second, file } = await fixture(t)
  const ws = open()
  const [source] = await ws.scan([file])
  await ws.read(source.id)
  ws.suggest(source.id)
  const { active } = await ws.createDraft('原项目', [{ ...source, thumb }])
  const project = ws.find(active).file
  const another = open(second)
  await assert.rejects(another.open(project))
  assert.deepEqual(await ws.read(source.id), original)
  await close(ws)
  assert.equal((await another.open(project)).active, active)
  another.suggest(undefined, '空项目')
  const empty = await another.createDraft('空项目', [])
  assert.equal(another.find(empty.active).count, 0)
  assert.throws(() => another.update(empty.active, 'trash', true))
  const moved = join(base, '新位置.isproject')
  await rename(project, moved)
  assert.equal(another.summaries()[0].summary.missing, true)
  await assert.rejects(another.open(project))
  await assert.rejects(another.open(another.find(empty.active).file, another.find(active)))
  assert.equal((await another.open(moved, another.find(active))).active, active)
  assert.equal(another.find(active).file, moved)
  await another.open(another.find(empty.active).file)
  another.update(active, 'rename', '新标题')
  another.update(active, 'trash', true)
  another.update(active, 'forget')
  assert.equal(another.find(active), undefined)
  await another.open(moved)
  assert.equal(another.find(active).name, '新标题')
  assert.deepEqual(await readFile(file), original)
})

test('项目损坏只隔离该文件，重启可进入其他项目，旧库释放必须检查生成图内容', async t => {
  const { seed, open, close, index } = await fixture(t)
  const { a } = await seed()
  const ws = open()
  await ws.split([])
  const two = ws.find('b').file
  await ws.open(two)
  await close(ws)
  const db = new DatabaseSync(two)
  try { db.prepare('UPDATE project_png_v1 SET png=?').run(master) } finally { db.close() }
  const corrupt = open()
  assert.throws(() => corrupt.release())
  assert.equal(query(index, 'SELECT * FROM photos').length, 3)
  await close(corrupt)
  await writeFile(two, 'broken database')
  const recovered = open()
  assert.equal(recovered.loadTransfer().active, '')
  await recovered.open(recovered.find('a').file)
  await assert.rejects(recovered.open(two))
  assert.deepEqual(await recovered.read(a.id), original)
  assert.equal(await readFile(two, 'utf8'), 'broken database')
  assert.equal(recovered.find('b').file, two)
})

test('拆分中断留下的未完成文件不被覆盖，重试仍能恢复旧库', async t => {
  const { seed, open, close } = await fixture(t)
  const { png, old } = await seed()
  const ws = open()
  const folder = ws.info().directory
  await rename(png, png + '.offline')
  await assert.rejects(ws.split([]))
  await close(ws)
  const partial = join(folder, '相册.isproject')
  await writeFile(partial, 'incomplete')
  await rename(png + '.offline', png)
  const retry = open()
  await retry.split([])
  assert.notEqual(retry.find('a').file, partial)
  assert.equal(await readFile(partial, 'utf8'), 'incomplete')
  await retry.open(retry.find('a').file)
  assert.deepEqual(expandTransfer(retry.loadTransfer()).projects[0], old.projects[0])
})

test('活动文件移位时拒绝保存及释放旧库', { skip: process.platform === 'win32' }, async t => {
  const { seed, open, index } = await fixture(t)
  await seed()
  const ws = open()
  await ws.split([])
  const file = ws.find('a').file
  await ws.open(file)
  const snapshot = ws.loadTransfer()
  // Simulate a mount disappearing while SQLite still has a live file handle.
  await rename(file, file + '.offline')
  try {
    await assert.rejects(ws.saveTransfer(snapshot))
    assert.throws(() => ws.release())
    assert.equal(query(index, 'SELECT * FROM photos').length, 3)
  } finally { await rename(file + '.offline', file) }
})

test('生成素材关联断裂时不能释放旧库，即使 PNG 本身仍通过摘要校验', async t => {
  const { seed, open, index } = await fixture(t)
  await seed()
  const ws = open()
  await ws.split([])
  const target = new DatabaseSync(ws.find('b').file)
  try { target.exec('DELETE FROM project_generated_v1') } finally { target.close() }
  assert.throws(() => ws.release())
  assert.equal(query(index, 'SELECT * FROM photos').length, 3)
})

test('仅有的项目离线时显示主页，不将占位项目写入磁盘，找回后继续编辑', async t => {
  const { open, close, base, index } = await fixture(t)
  const ws = open()
  ws.suggest(undefined, '自选')
  const { active } = await ws.createDraft('自选', [])
  const file = ws.find(active).file
  await close(ws)
  const moved = join(base, '另一位置.isproject')
  await rename(file, moved)
  const next = open()
  const snapshot = next.loadTransfer('workspace')
  assert.equal(snapshot.projectFiles.standby, true)
  assert.equal(snapshot.projects.find(p => p.id === active).summary.missing, true)
  await assert.rejects(next.saveTransfer(snapshot))
  assert.equal(query(index, 'SELECT * FROM project_index_v1').length, 1)
  const reopened = await next.open(moved, next.find(active))
  assert.equal(reopened.projectFiles.standby, false)
  assert.equal(reopened.active, active)
})

test('重新校验拒绝静默改变的缩略图或旧库，保留全部档案', async t => {
  const { seed, open, index } = await fixture(t)
  await seed()
  const ws = open()
  await ws.split([])
  const file = ws.find('b').file
  const db = new DatabaseSync(file)
  try {
    db.prepare('UPDATE photos SET thumbnail=?').run(thumb + 'x')
    assert.throws(() => ws.release())
    db.prepare('UPDATE photos SET thumbnail=?').run(thumb)
  } finally { db.close() }
  const old = new DatabaseSync(index)
  try { old.exec("UPDATE catalog SET content=json_set(content,'$.active','b')") }
  finally { old.close() }
  assert.throws(() => ws.release())
  assert.equal(query(index, 'SELECT * FROM photos').length, 3)
})

test('缺表的项目不会被自动补空，失败后原文件保持不动', async t => {
  const { seed, open } = await fixture(t)
  await seed()
  const ws = open()
  await ws.split([])
  const file = ws.find('b').file
  const db = new DatabaseSync(file)
  try { db.exec('DROP TABLE original_samples_v1') } finally { db.close() }
  const before = digest(await readFile(file))
  await assert.rejects(ws.open(file))
  assert.equal(digest(await readFile(file)), before)
  assert.throws(() => ws.release())
})

test('SQLite 空间耗尽会回滚编辑，释放空间后仍可按同一版本重试', async t => {
  const { base } = await fixture(t)
  const db = new DatabaseSync(join(base, 'capacity.isproject'))
  const doc = openLibrary(db.location(), raw, false, undefined, { db, project: true })
  try {
    const photo = { id: 'summer-1', name: 'test', thumb, edit: {} }
    const project = { id: 'a', current: photo.id, photos: [photo] }
    const packet = { active: 'a', presets: [], projects: [project] }
    const revision = await doc.saveDelta({ deltaV2: true, full: true, packet })
    const pages = db.prepare('PRAGMA page_count').get().page_count
    db.exec('PRAGMA max_page_count=' + pages)
    photo.edit = { lut: { data: 'x'.repeat(256 * 1024) } }
    const change = { deltaV2: true, full: false, packet, revision }
    await assert.rejects(doc.saveDelta(change), { errcode: 13 })
    assert.deepEqual(doc.load().projects[0].photos[0].edit, {})
    assert.equal(db.prepare('SELECT COUNT(*) n FROM edit_assets').get().n, 0)
    db.exec('PRAGMA max_page_count=4096')
    await doc.saveDelta(change)
    assert.deepEqual(doc.load().projects[0].photos[0].edit, photo.edit)
  } finally { await doc.close() }
})

test('只读项目拒绝写入式打开，不遗留锁或改变文件，恢复权限后可打开',
  { skip: process.platform === 'win32' || process.getuid?.() === 0 }, async t => {
    const { open, close } = await fixture(t)
    const ws = open()
    ws.suggest(undefined, '只读')
    const { active } = await ws.createDraft('只读', [])
    const { file } = ws.find(active)
    const dir = ws.info().directory
    await close(ws)
    const before = digest(await readFile(file))
    await chmod(file, 0o444)
    const next = open()
    try {
      assert.ok(next.info().standby)
      await assert.rejects(next.open(file))
      assert.equal(digest(await readFile(file)), before)
      assert.deepEqual(await readdir(dir), ['只读.isproject'])
    } finally { await chmod(file, 0o600) }
    assert.equal((await next.open(file)).active, active)
  })

test('首次和普通启动不创建项目、不持有项目锁、不加载编辑和原片，封面按需读取', async t => {
  const { open, close, index, second, file } = await fixture(t)
  const first = open()
  const folder = first.info().directory
  assert.deepEqual(first.loadTransfer('workspace').projects, [])
  assert.deepEqual(await readdir(folder), [])
  const [photo] = await first.scan([file])
  await first.read(photo.id)
  first.suggest(photo.id)
  const { active } = await first.createDraft('第一张', [{ ...photo, thumb, edit: { lut: { data: 'fixture-LUT' } } }])
  const project = first.find(active).file
  await close(first)
  const before = digest(await readFile(project))
  const home = open()
  const snapshot = home.loadTransfer('workspace')
  assert.equal(snapshot.active, '')
  assert.equal(snapshot.projectFiles.last, active)
  assert.ok(snapshot.projectFiles.standby)
  assert.equal(snapshot.projects[0].summary.count, 1)
  assert.deepEqual(snapshot.projects[0].photos, [])
  assert.equal(snapshot.editAssetsV1, undefined)
  assert.equal(home.originalAvailable(photo.id), false)
  assert.doesNotMatch(JSON.stringify(snapshot), /fixture-LUT|base64|summer-/)
  assert.deepEqual(home.thumbnail(snapshot.projects[0].summary.cover).data, preview)
  assert.equal(digest(await readFile(project)), before)
  assert.equal(query(index, 'SELECT * FROM project_index_v1').length, 1)
  const other = open(second)
  assert.equal((await other.open(project)).active, active)
  await assert.rejects(home.open(project))
  await close(other)
  assert.equal((await home.open(project)).active, active)
  assert.deepEqual(await home.read(photo.id), original)
})

test('启动后删除或替换使用中的项目文件不会写回旧句柄、覆盖新文件或移除原片',
  { skip: process.platform === 'win32' }, async t => {
    const { open, close, file, index } = await fixture(t)
    const ws = open()
    const [photo] = await ws.scan([file])
    await ws.read(photo.id)
    ws.suggest(photo.id)
    const { active } = await ws.createDraft('被移除', [{ ...photo, thumb }])
    const project = ws.find(active).file
    const snapshot = ws.loadTransfer()
    snapshot.projects[0].photos[0].favorite = true
    await rm(project)
    await assert.rejects(ws.saveTransfer(snapshot))
    await assert.rejects(readFile(project), { code: 'ENOENT' })
    await writeFile(project, 'replacement')
    await assert.rejects(ws.saveTransfer(snapshot))
    await close(ws)
    assert.equal(await readFile(project, 'utf8'), 'replacement')
    await rm(project)
    const next = open()
    assert.equal(next.loadTransfer().projects[0].summary.missing, true)
    next.update(active, 'trash', true)
    next.update(active, 'forget')
    assert.equal(query(index, 'SELECT * FROM project_index_v1').length, 0)
    assert.deepEqual(await readFile(file), original)
    await assert.rejects(readFile(project), { code: 'ENOENT' })
  })

test('尚未迁移旧库时直接打开外部项目，后续拆分仍保留两边的个人预设和项目索引', async t => {
  const { open, close, seed, second } = await fixture(t)
  await seed()
  const external = open(second)
  external.suggest(undefined, '另一个项目')
  const { active } = await external.createDraft('另一个项目', [])
  const path = external.find(active).file
  await close(external)
  const app = open()
  assert.equal((await app.open(path)).active, active)
  const packet = app.loadTransfer()
  const added = { name: '临时人像', values: { exposure: -1 } }
  packet.presets = [added]
  await app.saveTransfer(packet)
  await close(app)
  const again = open()
  assert.equal(again.loadTransfer().projects.length, 3)
  await again.split([])
  assert.equal(again.find(active).file, path)
  const result = await again.open(path)
  assert.deepEqual(result.presets, [added, ...presets])
})

test('升级只运行一次，自动迁移到可写安装根 projects，直接显示回收站及修图和导出统计', async t => {
  const { base, seed, profile, file, index } = await fixture(t)
  const root = join(base, 'ImageStride')
  const install = join(root, 'app')
  await mkdir(install, { recursive: true })
  await seed()
  await rename(file, file + '.offline')
  const options = { root, install, windows: true, profile, documents: base }
  const ws = openWorkspace(options, raw)
  const progress = []
  try {
    await ws.upgrade((done, total) => progress.push([done, total]))
    assert.deepEqual(progress, [[0, 2], [1, 2], [2, 2]])
    assert.equal(ws.find('a').file, join(root, 'projects', '相册.isproject'))
    assert.equal(ws.find('b').trashed, 1)
    const snapshot = ws.loadTransfer('workspace')
    assert.equal(snapshot.active, '')
    assert.deepEqual(snapshot.projects.map(p => [p.summary.count, p.summary.edited, p.summary.exported]),
      [[2, 2, 1], [1, 1, 0]])
    assert.deepEqual(snapshot.presets, [])
    assert.equal(query(index, 'SELECT * FROM photos').length, 3)
  } finally { await ws.close() }
  const next = openWorkspace(options, raw)
  try {
    await next.upgrade(assert.fail)
    assert.equal((await readdir(join(root, 'projects'))).length, 2)
  } finally { await next.close() }
})

test('新目标被占用时不静默改盘、不循环报错，旧库可打开，自选目录后手动重试', async t => {
  const { base, seed, profile, folder, index } = await fixture(t)
  const root = join(base, 'ImageStride'), install = join(root, 'app')
  await mkdir(install, { recursive: true })
  await writeFile(join(root, 'projects'), 'user file')
  await seed()
  const options = { root, install, windows: true, profile, documents: base }
  const ws = openWorkspace(options, raw)
  try {
    await assert.rejects(ws.upgrade())
    assert.equal(ws.info().directory, join(root, 'projects'))
    assert.equal(query(index, 'SELECT * FROM project_index_v1').length, 0)
    assert.equal((await ws.openLegacy('a')).active, 'a')
  } finally { await ws.close() }
  const next = openWorkspace(options, raw)
  try {
    await next.upgrade(assert.fail)
    assert.ok(next.info().legacy)
    next.directory(folder)
    await next.split()
    assert.equal(next.find('a').file, join(folder, '相册.isproject'))
    assert.equal(await readFile(join(root, 'projects'), 'utf8'), 'user file')
  } finally { await next.close() }
})

test('旧库任一预设素材损坏或提交前项目被替换都不发布半套索引', async t => {
  const { seed, index, open, close } = await fixture(t)
  await seed()
  const db = new DatabaseSync(index)
  const damage = db.prepare('UPDATE edit_assets SET payload=? WHERE payload=?')
  assert.equal(damage.run('bad', privateLut.data).changes, 1)
  const ws = open()
  await assert.rejects(ws.upgrade())
  assert.equal(query(index, 'SELECT * FROM project_index_v1').length, 0)
  damage.run(privateLut.data, 'bad')
  db.close()
  await assert.rejects(ws.split(done => {
    if (done === 2) {
      const path = query(index, "SELECT file FROM migration_v1 WHERE id='a'")[0].file
      const changed = new DatabaseSync(path)
      changed.exec('DELETE FROM catalog')
      changed.close()
    }
  }))
  assert.equal(query(index, 'SELECT * FROM project_index_v1').length, 0)
  assert.equal(query(index, 'SELECT * FROM photos').length, 3)
  await close(ws)
  const retry = open()
  await retry.split()
  assert.equal(retry.find('a').edited, 2)
})

test('空锁可恢复，活锁跨进程互斥，异常退出可重开，未知和被替换的锁不删除', async t => {
  const { base } = await fixture(t)
  const file = join(base, '锁.isproject'), marker = file + '.lock'
  await writeFile(file, 'project')
  await writeFile(marker, '')
  const child = () => spawnSync(process.execPath, ['-e',
    "require('./desktop/projects/format.cjs').lock(process.argv[1]);process.exit(0)", file], { timeout: 5000 })
  const guard = lock(file)
  assert.throws(() => lock(file))
  assert.match(child().stderr.toString(), /locked/)
  guard.release()
  assert.equal(child().status, 0)
  const recovered = lock(file)
  if (process.platform !== 'win32') {
    await rename(marker, marker + '.away')
    await writeFile(marker, 'unrelated')
    assert.throws(recovered.assertCurrent)
  }
  recovered.release()
  if (process.platform === 'win32') await writeFile(marker, 'unrelated')
  assert.throws(() => lock(file))
  assert.equal(await readFile(marker, 'utf8'), 'unrelated')
  assert.equal(await readFile(file, 'utf8'), 'project')
})

test('切换项目后预读只接受原导出范围，项目释放后不能重新借用', async t => {
  const { file, folder, open } = await fixture(t)
  const other = join(folder, 'outside.png')
  await writeFile(other, original)
  const ws = open()
  const photos = await ws.scan([file, other])
  for (const photo of photos) await ws.read(photo.id)
  ws.suggest(photos[0].id)
  const { active } = await ws.createDraft('批次', photos.map(p => ({ ...p, thumb })))
  await ws.exportOwner(active, [photos[0].id])
  ws.suggest(undefined, '其他')
  await ws.createDraft('其他', [])
  const fs = (await import('node:fs/promises')).default
  const opened: string[] = []
  const read = fs.open
  t.mock.method(fs, 'open', (path: string, mode: string) => {
    if (mode === 'r') opened.push(path)
    return read(path, mode)
  })
  ws.prepareExport(photos[1].id, 1024)
  ws.prepareExport(photos[0].id, 1024)
  assert.deepEqual(opened, [file])
  assert.deepEqual(await ws.read(photos[0].id, false, undefined, true), original)
  await ws.exportOwner()
  ws.prepareExport(photos[0].id, 1024)
  assert.deepEqual(opened, [file])
  await assert.rejects(ws.read(photos[0].id, false, undefined, true))
})

test('切换项目后批量导出只查询原项目授权的 RAW 缓存', async t => {
  const { profile, folder, open } = await fixture(t)
  const ws = open(profile, { rawExtensions: ['nef'], decodeRaw: async () => original })
  const files = ['one.nef', 'two.nef'].map(name => join(folder, name))
  for (const file of files) await writeFile(file, original)
  const photos = await ws.scan(files)
  const requests = photos.map(photo => photo.id)
  for (const photo of photos) await ws.read(photo.id)
  ws.suggest(photos[0].id)
  const { active } = await ws.createDraft('导出', photos.map(photo => ({ ...photo, thumb })))
  for (const photo of photos) await ws.read(photo.id)
  assert.deepEqual(await ws.cachedExportRaws(requests), requests)
  await ws.exportOwner(active, [photos[0].id])
  ws.suggest(undefined, '另一个')
  await ws.createDraft('另一个', [])
  assert.deepEqual(await ws.cachedExportRaws(requests), [photos[0].id])
  // One frame across two projects leaves less than a frame for the old owner.
  ws.resizeRawCache(original.length)
  assert.deepEqual(await ws.cachedExportRaws(requests), [])
  ws.resizeRawCache(0)
  assert.deepEqual(await ws.cachedExportRaws(requests), [])
  assert.deepEqual(await ws.read(photos[0].id, false, undefined, true), original)
  await ws.exportOwner()
  assert.deepEqual(await ws.cachedExportRaws(requests), [])
})

test('修改、导出、删除后按已保存记录更新摘要，索引写入中断后只恢复待提交项', async t => {
  const { open, close, index } = await fixture(t)
  const ws = open()
  ws.suggest(undefined, '统计')
  const originals = [0, 1].map(n => ({ id: 'summer-' + n, name: n + '.png', thumb, edit: {}, exported: false }))
  const { active } = await ws.createDraft('统计', originals)
  const current = ws.loadTransfer()
  const [a,b] = current.projects[0].photos
  const photos = [{ ...a, edit: { values: { contrast: 3 } }, exported: true }, b]
  const db = new DatabaseSync(index)
  db.exec("CREATE TRIGGER stop BEFORE UPDATE ON project_index_v1 BEGIN SELECT RAISE(ABORT,'stop'); END;")
  await ws.saveDelta({ deltaV2: true, full: false, revision: current.revisionV2,
    packet: { active, projects: [{ ...current.projects[0], photos: [photos[0]] }] } })
  assert.equal(ws.find(active).edited, 0)
  db.exec('DROP TRIGGER stop')
  db.close()
  await close(ws)
  const next = open()
  const summary = () => {
    const { count, edited, exported } = next.find(active)
    return [count, edited, exported]
  }
  assert.deepEqual(summary(), [2, 1, 1])
  assert.equal(query(index, 'SELECT * FROM pending_stats_v1').length, 0)
  await next.open(next.find(active).file)
  const packet = next.loadTransfer()
  packet.projects[0].photos.shift()
  packet.projects[0].current = b.id
  await next.saveTransfer(packet)
  assert.deepEqual(summary(), [1, 0, 0])
  await next.exportOwner(active, [b.id])
  next.suggest(undefined, '另一个')
  await next.createDraft('另一个', [])
  next.recordExports(active, [b.id, b.id])
  assert.deepEqual(summary(), [1, 0, 1])
})

test('进程在首个项目验证后退出，重启复用已验证文件且只发布一次索引', async t => {
  const { seed, index, open, profile, base } = await fixture(t)
  await seed()
  const options = { profile, root: profile, documents: join(base, '文档'), install: join(base, 'app') }
  const child = spawnSync(process.execPath, ['-e', `
    const ws = require('./desktop/projects/workspace.cjs').openWorkspace(JSON.parse(process.argv[1]), { rawExtensions: [] })
    ws.upgrade(done => { if (done === 1) process.exit(42) })
  `, JSON.stringify(options)], { timeout: 15000 })
  assert.equal(child.status, 42, child.stderr.toString())
  assert.equal(query(index, 'SELECT * FROM project_index_v1').length, 0)
  const [{ file, token }] = query(index, 'SELECT * FROM migration_v1')
  const before = digest(await readFile(file))
  const again = open()
  await again.upgrade()
  assert.equal(again.find('a').token, token)
  assert.equal(digest(await readFile(file)), before)
  assert.equal(again.loadTransfer().projects.length, 2)
  assert.equal(query(index, 'SELECT * FROM photos').length, 3)
})

test('损坏的预览可降级，损坏的配方和 LUT 隔离，增量及整库保存均保留隐藏记录', async t => {
  const { open, close, file, index } = await fixture(t)
  const ws = open()
  const [source] = await ws.scan([file])
  const draft = ws.suggest(source.id)
  const { active } = await ws.createDraft(draft.name, [{ ...source, thumb, edit: { lut: privateLut } }])
  const path = ws.find(active).file
  const packet = ws.loadTransfer()
  const healthy = { name: '健康', values: { exposure: 1 } }
  packet.presets = [presets[0], { ...healthy, preview: presets[0].preview },
    { ...healthy, name: '参数' }, { ...healthy, name: '记录' }, { ...healthy, name: '末尾' }]
  await ws.saveTransfer(packet)
  await close(ws)
  const db = new DatabaseSync(index)
  db.prepare('UPDATE global_assets_v1 SET payload=? WHERE payload=?').run('bad LUT', privateLut.data)
  db.prepare('UPDATE global_assets_v1 SET payload=? WHERE payload=?').run('bad thumbnail', thumb)
  db.exec(`UPDATE global_presets_v1 SET content=json_set(content,'$.values.exposure',999) WHERE position=2;
    UPDATE global_presets_v1 SET content='{' WHERE position=3`)
  db.close()
  const hidden = () => query(index, 'SELECT * FROM global_presets_v1 LEFT JOIN global_use_v1 USING(position) WHERE position IN (0,2,3)')
  const before = hidden()
  const next = open()
  const data = await next.open(path, undefined, '')
  assert.equal(data.projectFiles.presetStatus, 'partial')
  assert.deepEqual(data.presets, [healthy, packet.presets[4]])
  assert.deepEqual(data.presetAssets, [])
  assert.deepEqual(expandTransfer(data).projects[0].photos[0].edit.lut, privateLut)
  const session = createAssetSession(true)
  const current = session.restore({ active: '', projects: [], presets: data.presets, revisionV2: data.presetRevision })
  const renamed = { ...healthy, name: '改名' }
  for (const items of [[renamed, current.presets[1]], [renamed], [healthy, renamed]])
    await session.save({ ...current, presets: items }, assert.fail, next.savePresets)
  assert.deepEqual(next.loadTransfer().presets, [healthy, renamed])
  const full = next.loadTransfer()
  full.projects[0].photos[0].edit.values = { exposure: 0.75 }
  full.presets = [renamed]
  await next.saveTransfer(full)
  await close(next)
  const reopened = await open().open(path)
  assert.deepEqual(reopened.presets, [renamed])
  assert.deepEqual(expandTransfer(reopened).projects[0].photos[0].edit, { lut: privateLut, values: { exposure: 0.75 } })
  assert.deepEqual(hidden(), before)
  assert.equal(query(index, "SELECT * FROM global_assets_v1 WHERE payload='bad LUT'").length, 1)
})

test('预设元数据和整个全局库不可读时仍可直接打开、保存项目，不重建损坏库', async t => {
  const { open, close, index } = await fixture(t)
  const ws = open()
  ws.suggest(undefined, '正常')
  const { active } = await ws.createDraft('正常', [])
  const path = ws.find(active).file
  await close(ws)
  const db = new DatabaseSync(index)
  db.exec("UPDATE workspace_v1 SET settings='bad JSON'")
  db.close()
  for (const temporary of [false, true]) {
    if (temporary) await writeFile(index, 'invalid SQLite')
    const next = open()
    assert.equal(next.info().temporary, temporary)
    const data = await next.open(path)
    assert.equal(data.projectFiles.presetStatus, 'unavailable')
    assert.equal(data.projects[0].name, temporary ? '改名' : '正常')
    data.projects[0].name = temporary ? '再次保存' : '改名'
    await next.saveTransfer(data)
    await close(next)
    if (!temporary) assert.equal(query(index, 'SELECT settings FROM workspace_v1')[0].settings, 'bad JSON')
  }
  assert.equal((await open().open(path)).projects[0].name, '再次保存')
  assert.equal(await readFile(index, 'utf8'), 'invalid SQLite')
})

for (const state of ['未改变', '用户修改', '同内容替换']) test('迁移重试后复核旧副本 · ' + state, async t => {
  const { seed, open, close, index, file } = await fixture(t)
  const { png } = await seed()
  let ws = open()
  await rename(png, png + '.offline')
  await assert.rejects(ws.upgrade())
  const partial = join(ws.info().directory, '相册.isproject')
  await ws.openLegacy('a')
  const legacy = ws.loadTransfer()
  legacy.projects[0].name = '改过的旧项目'
  await ws.saveTransfer(legacy)
  await close(ws)
  await rename(png + '.offline', png)
  if (state === '用户修改') {
    const edited = new DatabaseSync(partial)
    edited.exec("UPDATE catalog SET content=json_set(content, '$.projects[0].name', '独立修改')")
    edited.close()
  }
  const prior = digest(await readFile(partial))
  ws = open()
  await ws.split()
  assert.equal(ws.find('a').name, '改过的旧项目')
  assert.ok(ws.info().archive && ws.info().migrationCopies)
  assert.equal(ws.summaries().filter(p => p.id === 'a').length, 1)
  assert.equal(query(index, 'SELECT * FROM photos').length, 3)
  await close(ws)
  ws = open()
  await ws.upgrade(assert.fail)
  const [copy] = ws.copies()
  assert.equal(copy.file, partial)
  assert.equal(ws.checkCopy(copy.token), state !== '用户修改')
  const changed = state !== '未改变'
  if (state === '同内容替换') {
    await rename(partial, partial + '.bak')
    await writeFile(partial, await readFile(partial + '.bak'))
  }
  const guard = lock(partial)
  try { assert.equal(ws.checkCopy(copy.token, true), false) } finally { guard.release() }
  assert.equal(digest(await readFile(partial)), prior)
  ws.release()
  assert.ok(ws.info().migrationCopies)
  assert.equal(ws.checkCopy(copy.token, true), !changed)
  if (changed) assert.equal(digest(await readFile(partial)), prior)
  else await assert.rejects(readFile(partial), { code: 'ENOENT' })
  assert.equal(ws.info().migrationCopies, changed)
  assert.deepEqual(await readFile(file), original)
  assert.equal((await ws.open(ws.find('a').file)).active, 'a')
})

test('内联全局预设转成分行存储时保留坏参数，健康预设仍可保存并重开', async t => {
  const { index, open, close } = await fixture(t)
  const ws = open()
  ws.suggest(undefined, '内联')
  const { active } = await ws.createDraft('内联', [])
  const path = ws.find(active).file
  await close(ws)
  const bad = { name: '异常', values: { exposure: 'bad' } }
  const usable = { name: '缺一张预览', values: { contrast: 5 } }
  const db = new DatabaseSync(index)
  db.prepare('UPDATE workspace_v1 SET settings=?').run(JSON.stringify({
    presets: [bad, ...presets, { ...usable, preview: { before: thumb } }], presetEdition: 2,
  }))
  db.close()
  const next = open()
  const data = await next.open(path)
  assert.deepEqual(data.presets, [...presets, usable])
  assert.equal(data.projectFiles.presetStatus, 'partial')
  data.presets = []
  await next.saveTransfer(data)
  await close(next)
  assert.deepEqual((await open().open(path)).presets, [])
  assert.equal(query(index, 'SELECT content FROM global_presets_v1')[0].content, JSON.stringify(bad))
})
