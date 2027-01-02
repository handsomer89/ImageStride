import { test, type TestContext } from 'node:test'
import { strict as assert } from 'node:assert'
import { DatabaseSync } from 'node:sqlite'
import { mkdtemp, realpath, writeFile, readFile, rm, rename } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openLibrary } from '../../desktop/library.cjs'
import { createRawCache } from '../../desktop/raw/startup-cache.cjs'
import { createAssetSession } from '../../src/platform/assets.ts'
import type { AssetTransfer } from '../../desktop/asset-fields.mjs'
import { chooseOriginal } from '../fixtures/relocation.ts'

test('desktop catalog uses opaque IDs and keeps virtual copies independent of the source entry', async (t) => {
  // macOS /var is a symlink. Use the physical directory like a native picker.
  const dir = await mkdtemp(join(await realpath(tmpdir()), 'ImageStride-sqlite-'))
  const file = join(dir, 'one.png')
  const database = join(dir, 'test.db')
  const bytes = Buffer.from('synthetic input')
  await writeFile(file, bytes)
  let lib = openLibrary(database, { rawExtensions: [], decodeRaw: null })
  t.after(async () => {
    lib.close()
    await rm(dir, { recursive: true, force: true })
  })
  const [entry] = await lib.scan([dir])
  assert.equal(entry.name, 'one.png')
  assert.equal('path' in entry, false)
  assert.deepEqual(await lib.read(entry.id), bytes)
  const thumb = 'data:image/png;base64,AA=='
  const project = (photos: unknown[]) => ({ projects: [{ id: 'work', photos }], active: 'work' })
  lib.save(project([{ ...entry, thumb }]))
  const copy = { id: lib.copy(entry.id), thumb }
  lib.save(project([{ ...entry, thumb: '' }, copy]))
  lib.close()
  lib = openLibrary(database, { rawExtensions: [], decodeRaw: null })
  assert.equal(lib.load().projects[0].photos[0].thumb, thumb)
  assert.throws(() => lib.save(project([{ id: 'no-file', thumb }])))
  assert.equal(lib.load().projects[0].photos.length, 2)
  lib.save(project([copy]))
  assert.throws(() => lib.original(entry.id))
  assert.deepEqual(await lib.read(copy.id), bytes)
  const moved = join(dir, 'renamed.png')
  await rename(file, moved)
  await assert.rejects(lib.read(copy.id))
  const result = await lib.relocate(copy.id, chooseOriginal(moved))
  assert.equal(result.status, 'failed')
  assert.match(result.message, /同名/)
  await rename(moved, file)
  const restored = await lib.relocate(copy.id, chooseOriginal(file))
  assert.equal(restored.status, 'ok', restored.message)
  assert.equal(restored.verified, true)
  lib.save(project([]))
  assert.deepEqual(await readFile(file), bytes)
})

async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'ImageStride-assets-'))
  const file = join(dir, 'test.db')
  const db = new DatabaseSync(file)
  const instances: ReturnType<typeof openLibrary>[] = []
  const open = () => {
    const lib = openLibrary(file, { rawExtensions: [], decodeRaw: null })
    instances.push(lib)
    return lib
  }
  t.after(async () => {
    for (const lib of instances) lib.close()
    db.close()
    await rm(dir, { recursive: true, force: true })
  })
  const count = () => db.prepare('SELECT count(*) AS n FROM edit_assets').get()!.n
  const catalog = () =>
    JSON.parse(db.prepare('SELECT content FROM catalog WHERE id=1').get()!.content as string)
  return { dir, db, open, count, catalog }
}

const thumb = 'data:image/png;base64,AA=='
const edit = {
  values: { exposure: -0.1 },
  lut: { data: 'cube1.' + 'a'.repeat(8192) },
  semantic: { map: { payload: 'mask' }, layers: [{ custom: { payload: 'paint' } }] },
  background: { matte: { payload: 'matte' } },
  repair: { patches: [{ map: { payload: 'patch' } }] },
}
const project = (photos: unknown[]) => ({
  active: 'work',
  projects: [{ id: 'work', name: '影集', photos }],
  presets: [{ name: '1', lut: edit.lut }],
})

test('连建副本跨两次保存继承正确原片，未提交的副本不会进入共享导入清单', async t => {
  const { dir } = await fixture(t)
  const pending = new Map()
  const open = () => openLibrary(':memory:', { rawExtensions: [] }, false, undefined, { pending })
  const owner = open(), other = open()
  t.after(async () => { await owner.close(); await other.close() })
  const file = join(dir, 'listed.jpg')
  await writeFile(file, 'sample')
  const [a] = await owner.scan([file])
  owner.save(project([{ ...a, thumb }]))
  const b = { id: owner.copy(a.id), thumb }
  const c = { id: owner.copy(b.id), thumb }
  assert.equal(other.originalAvailable(b.id), false)
  owner.save(project([b]))
  assert.equal(owner.original(c.id), file)
  owner.save(project([c]))
  assert.equal(String(await owner.read(c.id)), 'sample')
  const abandoned = owner.copy(c.id)
  await owner.close()
  assert.equal(other.originalAvailable(abandoned), false)
  assert.equal(pending.size, 0)
})

test('预取不附着 RAW，虚拟副本的独立调色可复用已授权原片的启动缓存', async (t) => {
  const { dir, db } = await fixture(t)
  const file = join(dir, 'shared.nef')
  const cache = join(dir, 'last-raw-v1.cache')
  await writeFile(file, 'fixture')
  const camera = { model: 'Test' }
  let decodes = 0
  const decoder = {
    rawExtensions: ['nef'],
    async decodeRaw(_file: string, notify: (info: object) => void) {
      decodes++
      notify(camera)
      return Buffer.from('frame')
    },
  }
  const open = () => openLibrary(join(dir, 'test.db'), decoder, false, createRawCache(dir, false))
  let lib = open()
  const [a] = await lib.scan([file])
  const b = lib.copy(a.id)
  const original = { ...a, camera, thumb }
  const copy = { ...original, id: b, copyOf: a.id, edit }
  const save = (current: string) => lib.save({
    active: 'p',
    projects: [{ id: 'p', photos: [original, copy], current }],
  })
  save(a.id)
  await lib.close()
  await createRawCache(dir, false).configure(true)
  async function prefetch() {
    lib = open()
    lib.loadTransfer()
    const bytes = await lib.read(a.id)
    assert.equal(await lib.read(b, true), bytes)
    assert.equal(lib.cameraInfo(b), undefined)
  }
  async function expectNoSave() {
    const before = decodes
    await lib.close()
    assert.equal(decodes, before)
    await assert.rejects(readFile(cache), { code: 'ENOENT' })
  }
  await prefetch()
  save(b)
  await lib.close()
  lib = open()
  lib.loadTransfer()
  assert.equal(String(await lib.read(b)), 'frame')
  assert.equal(decodes, 1)
  save(a.id)
  await lib.close()
  await prefetch()
  save(b)
  await writeFile(file, 'changed before exit')
  await expectNoSave()
  await prefetch()
  save(b)
  db.prepare('DELETE FROM photos WHERE id=?').run(b)
  await expectNoSave()
})

test('自动保存复用已有缩略图与素材，切图只修改清单', async (t) => {
  const { db, open, count } = await fixture(t)
  const lib = open()
  const input = {
    active: 'work',
    projects: [{
      ...project([{ id: 'summer-0', edit, thumb }, { id: 'summer-1', edit, thumb }]).projects[0],
      current: 'summer-0',
    }],
  }
  lib.save(input)
  db.exec(`
    CREATE TRIGGER noClone BEFORE INSERT ON photos BEGIN SELECT RAISE(ABORT,'thumbnail'); END;
    CREATE TRIGGER noThumbnail BEFORE UPDATE ON photos BEGIN SELECT RAISE(ABORT,'thumbnail'); END;
    CREATE TRIGGER noAsset BEFORE INSERT ON edit_assets BEGIN SELECT RAISE(ABORT,'asset'); END;
  `)
  const packet = lib.loadTransfer('workspace')
  packet.editAssetsV1 = []
  packet.projects[0].current = 'summer-1'
  await lib.saveTransfer(packet)
  assert.equal(count(), 5)
  assert.equal(lib.load().projects[0].current, 'summer-1')
})

test('0.3 旧表和内联项目可无损读取，首次成功写入才迁移，目录保留原有布局', async (t) => {
  const { db, open, count, catalog } = await fixture(t)
  db.exec(`
    CREATE TABLE catalog (id INTEGER PRIMARY KEY CHECK(id=1), content TEXT NOT NULL);
    CREATE TABLE photos (id TEXT PRIMARY KEY, original TEXT, thumbnail TEXT NOT NULL);
  `)
  const legacy = project([{ id: 'summer-0', edit }])
  db.prepare('INSERT INTO catalog VALUES(1,?)').run(JSON.stringify(legacy))
  db.prepare('INSERT INTO photos VALUES(?,NULL,?)').run('summer-0', thumb)
  const lib = open()
  const session = createAssetSession()
  const loaded = session.restore(lib.loadTransfer())
  assert.deepEqual(loaded, project([{ id: 'summer-0', edit, thumb }]))
  assert.deepEqual(catalog(), legacy)
  assert.equal(count(), 0)
  await session.save(loaded, async (packet) => lib.save(packet))
  assert.equal(count(), 5)
  const compact = catalog()
  assert.equal('editAssetsV1' in compact, false)
  assert.equal(JSON.stringify(compact).includes(edit.lut.data), false)
  assert.equal(compact.projects[0].photos[0].edit.lut.data, compact.presets[0].lut.data)
  // 0.3 reads the same catalog and spreads unknown properties on edits.
  compact.projects[0].photos[0].edit.values.exposure = 1.5
  db.prepare('UPDATE catalog SET content=? WHERE id=1').run(JSON.stringify(compact))
  loaded.projects[0].photos[0].edit.values.exposure = 1.5
  const reopened = open()
  assert.deepEqual(reopened.load(), loaded)
  const next = createAssetSession()
  const restored = next.restore(reopened.loadTransfer())
  await next.save(restored, async (packet) => {
    assert.equal(packet.editAssetsV1!.length, 0)
    reopened.save(packet)
  })
})

test('虚拟副本、回收站、跨项目和预设共用同一份数据，最后一处引用删除才回收', async (t) => {
  const { dir, open, count, db } = await fixture(t)
  const lib = open()
  const path = join(dir, 'sample.png')
  const source = 'synthetic original bytes that must not enter the database'
  await writeFile(path, source)
  const [entry] = await lib.scan([path])
  const copy = { id: lib.copy(entry.id), thumb, edit }
  const first = project([{ id: entry.id, thumb, edit }])
  const trash = { id: 'trash', name: '回收站', photos: [copy], trashed: true }
  const both = { ...first, projects: [...first.projects, trash] }
  lib.save(both)
  assert.equal(count(), 5)
  assert.deepEqual(lib.load(), both)
  assert.equal(lib.loadTransfer().editAssetsV1.length, 5)
  assert.equal(db.prepare('SELECT count(*) AS n FROM edit_assets WHERE payload=?').get(source)!.n, 0)
  lib.save({ ...both, projects: [project([]).projects[0], trash] })
  assert.equal(count(), 5)
  assert.equal((await lib.read(copy.id)).toString(), source)
  lib.save(project([]))
  assert.equal(count(), 1)
  lib.save({ ...project([]), presets: [] })
  assert.equal(count(), 0)
  assert.equal(await readFile(path, 'utf8'), source)
})

test('撤销、重做、替换、写入回滚和重试不会使引用失效', async (t) => {
  const { db, open, count } = await fixture(t)
  const lib = open()
  const session = createAssetSession()
  const first = project([{ id: 'summer-0', edit, thumb }]) as unknown as AssetTransfer
  const send = async (packet: AssetTransfer) => lib.save(packet)
  await session.save(first, send)
  const second = structuredClone(first)
  second.projects[0].photos[0].edit.repair!.patches[0].map.payload = 'new-patch'
  db.exec(`CREATE TRIGGER failWrite BEFORE UPDATE ON catalog BEGIN SELECT RAISE(ABORT,'full'); END;`)
  await assert.rejects(session.save(second, send), /full/)
  assert.deepEqual(lib.load(), first)
  assert.equal(count(), 5)
  db.exec('DROP TRIGGER failWrite')
  for (const next of [second, first, second]) {
    await session.save(next, async (packet) => {
      assert.equal(packet.editAssetsV1!.length, 1)
      lib.save(packet)
    })
    assert.deepEqual(lib.load(), next)
    assert.equal(count(), 5)
  }
})

test('无效上传、重复或缺失引用不覆盖数据库，打开损坏记录时立即报错', async (t) => {
  const { open, db, count } = await fixture(t)
  const lib = open()
  const initial = project([{ id: 'summer-0', edit, thumb }])
  lib.save(initial)
  const packet = lib.loadTransfer()
  const [key, payload] = packet.editAssetsV1[0]
  assert.throws(() => lib.save({ ...packet, editAssetsV1: [[key, 'wrong']] }), /校验失败/)
  assert.throws(
    () =>
      lib.save({
        ...packet,
        editAssetsV1: [
          [key, payload],
          [key, payload],
        ],
      }),
    /重复/,
  )
  assert.throws(() => lib.save({ ...packet, editAssetsV1: [['extra', 'junk']] }), /未引用/)
  const clone = structuredClone(packet)
  clone.projects[0].photos[0].edit.lut.data = '@imagestride:edit:1:' + '0'.repeat(64)
  assert.throws(() => lib.save(clone), /引用丢失/)
  assert.equal(count(), 5)
  assert.deepEqual(lib.load(), initial)
  db.prepare('UPDATE edit_assets SET payload=? WHERE id=?').run('corrupt', key)
  assert.throws(() => lib.loadTransfer(), /数据不完整/)
  db.prepare('DELETE FROM edit_assets WHERE id=?').run(key)
  assert.throws(() => lib.load(), /数据不完整/)
})

test('SQLite 自行回滚时保留错误原因、新增原片授权和缩略图，重试可正常提交', async (t) => {
  const { dir, db, open, count } = await fixture(t)
  const file = join(dir, 'addition.png')
  await writeFile(file, 'test-only')
  const lib = open()
  const [entry] = await lib.scan([file])
  const input = project([{ id: entry.id, edit, thumb }]) as unknown as AssetTransfer
  const state = createAssetSession()
  db.exec(
    `CREATE TRIGGER reject BEFORE INSERT ON catalog BEGIN SELECT RAISE(ROLLBACK,'forced rollback'); END;`,
  )
  await assert.rejects(
    state.save(input, async (packet) => lib.save(packet)),
    /forced rollback/,
  )
  assert.equal(count(), 0)
  assert.equal(lib.load(), undefined)
  assert.equal(db.prepare('SELECT count(*) AS n FROM photos').get()!.n, 0)
  assert.equal((await lib.read(entry.id)).toString(), 'test-only')
  db.exec('DROP TRIGGER reject')
  await state.save(input, async (packet) => {
    assert.equal(packet.projects[0].photos[0].thumb, thumb)
    assert.equal(packet.editAssetsV1!.length, 5)
    lib.save(packet)
  })
  assert.deepEqual(lib.load(), input)
})
