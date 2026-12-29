import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, mkdir, rm, realpath, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { openWorkspace } from '../../desktop/projects/workspace.cjs'
import { createAssetSession } from '../../src/platform/assets.ts'
import { parseCube } from '../../src/engine/lut.ts'
import { blank } from '../../src/core/model.ts'

test('500 张项目只写变化的行，切片不改缩略图，切项目不加载其他项目的图片和蒙版', async t => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'stride-500-')))
  const profile = join(base, 'profile')
  await mkdir(profile)
  const ws = openWorkspace({ profile, root: profile, documents: base, install: join(base, 'app') }, { rawExtensions: [] })
  t.after(async () => { await ws.close(); await rm(base, { recursive: true, force: true }) })
  const thumb = 'data:image/jpeg;base64,' + Buffer.alloc(12000).toString('base64')
  const photos = Array.from({ length: 500 }, (_, index) => ({
    id: 'summer-' + index, name: index + '.jpg', width: 500, height: 500, thumb, exported: false,
    edit: { ...blank(), layers: [{ kind: 'image', src: 'shared' }] },
  }))
  ws.suggest(undefined, '五百张')
  const session = createAssetSession()
  const lib = session.restore(await ws.createDraft('五百张', photos))
  let project = lib.projects[0]
  const path = ws.find(project.id).file
  const doc = new DatabaseSync(path)
  doc.exec(`
    CREATE TABLE counter(n INTEGER);
    INSERT INTO counter VALUES(0);
    CREATE TRIGGER countEdits AFTER UPDATE ON photo_edits_v2 BEGIN UPDATE counter SET n=n+1; END;
    CREATE TRIGGER noThumb BEFORE UPDATE ON photos BEGIN SELECT RAISE(ABORT,'thumbnail'); END;
    CREATE TRIGGER noAsset BEFORE INSERT ON edit_assets BEGIN SELECT RAISE(ABORT,'asset'); END;
  `)
  let writes = 0
  const send = (change) => {
    assert.equal(change.full, false)
    const dirty = change.packet.projects[0].photos
    assert.ok(dirty.length <= 1)
    assert.equal(change.packet.editAssetsV1.length, 0)
    assert.ok(JSON.stringify(change).length < 8000)
    writes += dirty.length
    return ws.saveDelta(change)
  }
  try {
    for (let i = 1; i <= 20; ++i) {
      const next = { ...project, current: photos[i].id }
      await session.save({ ...lib, projects: [next] }, ws.saveTransfer, send)
      const edited = project.photos.slice()
      edited[i] = { ...edited[i], favorite: true }
      project = { ...next, photos: edited }
      await session.save({ ...lib, projects: [{ ...next, photos: edited }] }, ws.saveTransfer, send)
    }
    assert.equal(writes, 20)
    assert.equal(doc.prepare('SELECT n FROM counter').get().n, 20)
    doc.exec('DROP TRIGGER noThumb; DROP TRIGGER noAsset; DROP TRIGGER countEdits; DROP TABLE counter')
  } finally { doc.close() }
  ws.suggest(undefined, '空白')
  const other = await ws.createDraft('空白', [])
  const inactive = other.projects.find(p => p.id === project.id)
  assert.equal(inactive.summary.count, 500)
  assert.equal(inactive.photos.length, 0)
  assert.equal(other.editAssetsV1.length, 0)
  assert.ok(JSON.stringify(other).length < 2000)
  const reopened = await ws.open(path)
  assert.equal(reopened.projects[0].photos.filter(p => p.favorite).length, 20)
  assert.equal(reopened.editAssetsV1.length, 1)
})

test('内联全局预设转换后只传并写变化行，共用素材去重，切换项目不重发，失败可重试', async t => {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'stride-presets-')))
  const profile = join(base, 'profile'), file = join(profile, 'library.sqlite3')
  await mkdir(profile)
  const options = { profile, root: profile, documents: base, install: join(base, 'app') }
  const open = () => openWorkspace(options, { rawExtensions: [] })
  let ws = open()
  const db = new DatabaseSync(file)
  t.after(async () => { db.close(); await ws.close(); await rm(base, { recursive: true, force: true }) })
  ws.suggest(undefined, '第一组')
  const { active } = await ws.createDraft('第一组', [])
  const path = ws.find(active).file
  await ws.close()

  const lut = parseCube('LUT_3D_SIZE 20\n' + Array.from({ length: 8000 }, (_, i) =>
    [i % 20, Math.floor(i / 20) % 20, Math.floor(i / 400)].map(x => x / 19).join(' ')).join('\n'), 'test.cube')
  const preview = { before: 'data:image/jpeg;base64,' + 'A'.repeat(4096),
    after: 'data:image/jpeg;base64,' + 'B'.repeat(4096) }
  const presets = Array.from({ length: 24 }, (_, i) => ({
    name: String(i), values: { exposure: i / 10 }, keywords: ['日光'], lut, preview,
  }))
  const before = JSON.stringify({ presets, presetEdition: 2 })
  const update = db.prepare('UPDATE workspace_v1 SET settings=? WHERE settings<>?')
  update.run(before, before)
  const checkpoint = () => db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
  const bytes = async () => (await stat(file + '-wal')).size
  checkpoint()
  const prior = JSON.stringify({ presets: presets.with(3, { ...presets[3], name: 'sunrise' }), presetEdition: 2 })
  update.run(prior, prior)
  const oldWal = await bytes()
  update.run(before, before)
  ws = open()
  const initial = await ws.open(path, undefined, '')
  assert.equal(initial.presetAssets.length, 3)
  assert.equal(initial.editAssetsV1.length, 0)
  const session = createAssetSession(true)
  const current = session.restore({ active: '', projects: [], presets: initial.presets, presetEdition: 2,
    editAssetsV1: initial.presetAssets, revisionV2: initial.presetRevision })
  assert.deepEqual(current.presets, presets)
  const changed = { ...current, presets: current.presets.with(3, { ...current.presets[3], name: 'sunrise' }) }
  db.exec(`
    CREATE TRIGGER noPayload BEFORE INSERT ON global_assets_v1 BEGIN SELECT RAISE(ABORT,'asset'); END;
    CREATE TRIGGER oneRow BEFORE UPDATE ON global_presets_v1 WHEN OLD.position!=3 BEGIN SELECT RAISE(ABORT,'row'); END;
    CREATE TRIGGER stop BEFORE UPDATE ON workspace_v1 BEGIN SELECT RAISE(ABORT,'stop'); END;
  `)
  await assert.rejects(session.save(changed, assert.fail, ws.savePresets), /stop/)
  assert.deepEqual(ws.loadTransfer().presets, presets)
  db.exec('DROP TRIGGER stop')
  checkpoint()
  let sent = 0, revision = ''
  await session.save(changed, assert.fail, async change => {
    sent = Buffer.byteLength(JSON.stringify(change))
    assert.deepEqual(change.presetRows, { length: 24, positions: [3] })
    assert.deepEqual(change.packet.editAssetsV1, [])
    return revision = ws.savePresets(change)
  })
  const newWal = await bytes()
  assert.ok(sent < 2048 && newWal < oldWal)
  assert.deepEqual(ws.loadTransfer().presets, changed.presets)
  ws.suggest(undefined, '第二组')
  const other = await ws.createDraft('第二组', [], revision)
  assert.equal(other.presetRevision, revision)
  assert.equal(other.presetAssets, undefined)
  assert.equal(other.presets.length, 0)
  t.diagnostic(JSON.stringify({ priorJSON: Buffer.byteLength(prior), sent, oldWal, newWal,
    assetsRewritten: 0, switchPayload: Buffer.byteLength(JSON.stringify(other)) }))
  db.exec('DROP TRIGGER noPayload; DROP TRIGGER oneRow')
  const ordered = { ...current, presets: [changed.presets[3], changed.presets[0]] }
  await session.save(ordered, assert.fail, ws.savePresets)
  assert.deepEqual(ws.loadTransfer().presets, ordered.presets)
  await session.save({ ...current, presets: [] }, assert.fail, ws.savePresets)
  assert.equal(db.prepare('SELECT count(*) n FROM global_assets_v1').get().n, 0)
  await session.save(ordered, assert.fail, ws.savePresets)
  await ws.close()
  ws = open()
  assert.deepEqual((await ws.open(path)).presets, ordered.presets)
})
