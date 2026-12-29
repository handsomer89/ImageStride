import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, mkdir, rm, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { openWorkspace } from '../../desktop/projects/workspace.cjs'
import { createAssetSession } from '../../src/platform/assets.ts'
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
