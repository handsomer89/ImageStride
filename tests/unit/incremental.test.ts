import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { setImmediate } from 'node:timers/promises'
import { DatabaseSync } from 'node:sqlite'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openLibrary } from '../../desktop/library.cjs'
import { createAssetSession, type ChangePacket } from '../../src/platform/assets.ts'
import type { Library } from '../../src/core/model.ts'

const thumb = 'data:image/png;base64,AA=='
const lut = { name: '测试', data: 'cube1.' + 'A'.repeat(65536) }
const snapshot = (photos: unknown[]) => ({
  active: 'a', projects: [{ id: 'a', photos }, { id: 'b', photos: [] }], presets: [],
}) as unknown as Library

async function setup(t: TestContext, options = { rawExtensions: [] as string[] }) {
  const dir = await mkdtemp(join(tmpdir(), 'stride-delta-'))
  const file = join(dir, 'test.db')
  const db = new DatabaseSync(file)
  let lib = openLibrary(file, options)
  const reopen = async () => {
    await lib.close()
    lib = openLibrary(file, options)
    return lib
  }
  t.after(async () => {
    await lib.close()
    db.close()
    await rm(dir, { recursive: true })
  })
  return { dir, file, db, lib, reopen }
}
function editor(lib: ReturnType<typeof openLibrary>) {
  const session = createAssetSession()
  const packets: ChangePacket[] = []
  return {
    packets,
    restore: () => session.restore(lib.loadTransfer('workspace')),
    save: (value: Library) => session.save(value, lib.saveTransfer, async packet => {
      packets.push(packet)
      return lib.saveDelta(packet)
    }),
  }
}

test('v1 only migrates on commit, focus touches no photo, stale writers and aborted edits cannot replace v2', async t => {
  const { db, lib, reopen, file } = await setup(t)
  lib.save(snapshot([0, 1, 2].map(i => ({ id: 'summer-' + i, thumb, edit: { lut } }))))
  const session = editor(lib)
  const initial = session.restore()
  const header = () => JSON.parse(db.prepare('SELECT content FROM catalog').get()!.content as string)
  assert.equal(header().revisionV2, undefined)
  const deny = () => db.exec("CREATE TRIGGER deny BEFORE UPDATE ON catalog BEGIN SELECT RAISE(ABORT, 'full'); END")
  deny()
  await assert.rejects(session.save(initial), /full/)
  assert.equal(header().revisionV2, undefined)
  assert.equal(lib.load().projects[0].photos.length, 3)
  db.exec('DROP TRIGGER deny')
  await session.save(initial)
  const stale = editor(lib)
  const older = stale.restore()
  db.exec(`CREATE TABLE touches(id TEXT);
    CREATE TRIGGER edits AFTER UPDATE ON photo_edits_v2 BEGIN INSERT INTO touches VALUES (NEW.id); END;`)
  const [project, second] = initial.projects
  const focus = { ...initial, projects: [{ ...project, current: 'summer-2' }, second] }
  await session.save(focus)
  assert.deepEqual(db.prepare('SELECT * FROM touches').all(), [])
  assert.equal(session.packets.at(-1)?.full, false)
  assert.equal(session.packets.at(-1)?.packet.projects[0].photos.length, 0)
  await assert.rejects(stale.save(older), /已更改/)
  const batch = { ...focus, projects: [{ ...focus.projects[0], photos: project.photos.map(
    (p, i) => i ? { ...p, rating: 4, edit: { ...p.edit, lut: undefined } } : p,
  ) }, second] }
  deny()
  await assert.rejects(session.save(batch))
  assert.deepEqual(db.prepare('SELECT * FROM touches').all(), [])
  db.exec('DROP TRIGGER deny')
  await session.save(batch)
  assert.equal(db.prepare('SELECT * FROM touches').all().length, 2)
  const assets = () => db.prepare('SELECT count(*) n FROM edit_assets').get()!.n
  assert.equal(assets(), 1)
  const noLut = { ...batch, projects: [{ ...batch.projects[0], photos: batch.projects[0].photos.map(
    p => ({ ...p, edit: { ...p.edit, lut: undefined } }),
  ) }, second] }
  await session.save(noLut)
  assert.equal(assets(), 0)
  await session.save(batch)
  assert.equal(session.packets.at(-1)?.packet.editAssetsV1?.length, 1)
  assert.equal(assets(), 1)
  // Abruptly terminate a second writer in a transaction, with dirty pages
  // forced past its small pager cache. The last acknowledged batch must win.
  const writer = spawnSync(process.execPath, ['-e', `
    const db = new (require('node:sqlite').DatabaseSync)(process.argv[1])
    db.exec("PRAGMA cache_size=1; BEGIN IMMEDIATE; UPDATE photo_edits_v2 SET content=zeroblob(1048576); DELETE FROM catalog")
    process.exit(12)
  `, file])
  assert.equal(writer.status, 12)
  const restored = editor(await reopen()).restore()
  assert.equal(restored.projects[0].photos[0].edit.lut?.data, lut.data)
  assert.equal(restored.projects[0].photos[1].rating, 4)
  assert.equal(restored.projects[0].current, 'summer-2')
  assert.equal(restored.projects.length, 2)
  assert.equal(db.prepare('PRAGMA integrity_check').get()!.integrity_check, 'ok')
})

test('pending picker, failed save, copy undo/redo, project moves and abandoned IDs have separate lifetimes', async t => {
  const { dir, lib, reopen } = await setup(t)
  const file = join(dir, 'pic.png')
  await writeFile(file, 'sample')
  const [a] = await lib.scan([file])
  const [b] = await lib.scan([file])
  const session = editor(lib)
  await session.save(snapshot([]))
  await lib.discard([b.id])
  await assert.rejects(lib.read(b.id))
  await assert.rejects(session.save(snapshot([{ ...a, thumb }, { id: 'unregistered', thumb }])))
  const photo = { ...a, thumb }
  const only = snapshot([photo])
  await session.save(only)
  const copy = { ...photo, id: lib.copy(a.id), copyOf: a.id }
  const pair = snapshot([photo, copy])
  await session.save(pair)
  await session.save(only)
  await session.save(pair)
  const moved = snapshot([])
  moved.projects[1].photos = pair.projects[0].photos.toReversed()
  await session.save(moved)
  await lib.discard([a.id, copy.id])
  assert.equal((await lib.read(copy.id)).toString(), 'sample')
  await session.save(only)
  await assert.rejects(lib.read(copy.id))
  const next = await reopen()
  assert.equal(next.load().projects[0].photos.length, 1)
  assert.equal((await next.read(a.id)).toString(), 'sample')
})

test('shared ordinary RAW only cancels the last borrower, stays busy through drain, then permits retry', async t => {
  const started = Promise.withResolvers<void>()
  const drain = Promise.withResolvers<void>()
  let requests = 0, aborted = false, attached = 0
  const options = {
    rawExtensions: ['nef'],
    async expectedRawVariant() { ++attached },
    async decodeRaw(_file: string, _value: number, _notify: unknown, _recover: unknown, {signal}: {signal: AbortSignal}) {
      if (++requests === 1) {
        signal.addEventListener('abort', () => { aborted = true })
        started.resolve()
        await drain.promise
      }
      return Buffer.from('frame')
    },
  }
  const { dir, lib } = await setup(t, options)
  const file = join(dir, 'one.nef')
  await writeFile(file, 'raw')
  const [a] = await lib.scan([file])
  const copy = lib.copy(a.id)
  const first = new AbortController(), second = new AbortController()
  const read = (id: string, c: AbortController) => lib.read(id, 0, false, false, c.signal)
  const one = read(a.id, first)
  await started.promise
  const two = read(copy, second)
  while (attached < 2) await setImmediate()
  first.abort()
  await assert.rejects(one, { name: 'AbortError' })
  assert.equal(aborted, false)
  assert.equal(requests, 1)
  second.abort()
  await assert.rejects(two, { name: 'AbortError' })
  assert.ok(aborted && lib.decoding)
  drain.resolve()
  await setImmediate()
  assert.equal(lib.decoding, false)
  assert.equal((await lib.read(a.id)).toString(), 'frame')
  assert.equal(requests, 2)
  await lib.discard([a.id, copy])
  await assert.rejects(lib.read(copy))
})
