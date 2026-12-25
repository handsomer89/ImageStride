import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { mkdtemp, writeFile, readFile, rm, rename } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openLibrary } from '../../desktop/library.cjs'

test('desktop catalog uses opaque IDs and keeps virtual copies independent of the source entry', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'ImageStride-sqlite-'))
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
  await assert.rejects(lib.locate(copy.id, moved))
  await rename(moved, file)
  assert.ok(await lib.locate(copy.id, file))
  lib.save(project([]))
  assert.deepEqual(await readFile(file), bytes)
})
