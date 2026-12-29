import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mkdtemp, mkdir, realpath, writeFile, readFile, rename, cp, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { openLibrary } from '../../desktop/library.cjs'
import { buildOriginalPaths } from '../../desktop/originals/portable.cjs'
import { chooseOriginal } from '../fixtures/relocation.ts'

const bytes = Buffer.alloc(220_000, 42)
const wrong = Buffer.from(bytes)
wrong[bytes.length >> 1] ^= 255
const thumb = 'data:image/png;base64,AA=='
const content = (photos: unknown[]) => ({
  active: 'a', projects: [{ id: 'a', name: '旅途', photos }], presets: [],
})

async function fixture(t: TestContext, assertCurrent?: () => void) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'stride-portable-')))
  const first = join(root, '旧盘')
  const moved = join(root, '新盘')
  const archive = join(root, '备份')
  await mkdir(first)
  await mkdir(archive)
  const file = (folder: string) => join(folder, '旅途.isproject')
  const open = (folder: string) =>
    openLibrary(file(folder), { rawExtensions: ['nef'] }, false, undefined, { project: true, assertCurrent })
  let library = open(first)
  t.after(async () => {
    await library.close()
    await rm(root, { recursive: true, force: true })
  })
  const add = async (name: string, enroll = true) => {
    const source = join(first, name)
    await writeFile(source, bytes)
    const [item] = await library.scan([source])
    if (enroll) await library.read(item.id)
    return { ...item, thumb }
  }
  const reopen = (folder: string) => {
    library.close()
    library = open(folder)
    return library
  }
  return { root, first, moved, archive, file, library, add, reopen }
}

test('跨盘优先相对原片，虚拟副本继承；同名错片回退，缓存失效后拒绝错片', async (t) => {
  const { first, moved, library, add, reopen } = await fixture(t)
  const photo = await add('海滩.png')
  const copy = { ...photo, id: library.copy(photo.id), name: '副本.png', copyOf: photo.id }
  library.save(content([photo, copy]))
  await library.close()
  await cp(first, moved, { recursive: true })
  const previous = join(first, photo.name)
  const next = join(moved, photo.name)
  let reads = 0
  const read = fs.readSync
  t.mock.method(fs, 'readSync', (...args: unknown[]) => {
    const n = Reflect.apply(read, fs, args)
    reads += n
    return n
  })
  const current = reopen(moved)
  const snapshot = current.loadTransfer('workspace')
  assert.equal(snapshot.projects[0].photos.length, 2)
  assert.ok(!JSON.stringify(snapshot).includes(first))
  assert.equal(reads, 0, '打开项目不探测任何原片')
  assert.equal(current.original(photo.id), next)
  assert.equal(current.original(copy.id), next)
  assert.equal(reads, 48 * 1024, '副本共用固定抽样')
  await writeFile(next, wrong)
  assert.equal(current.original(photo.id), previous)
  await writeFile(previous, wrong)
  assert.equal(current.originalAvailable(photo.id), false)
  assert.equal(current.originalAvailable(current.copy(copy.id)), false)
  await assert.rejects(current.read(copy.id))
  await writeFile(next, bytes)
  assert.deepEqual(await current.read(copy.id), bytes)
  current.save(content([]))
  assert.equal(current.db.prepare('SELECT count(*) n FROM original_paths_v1').get().n, 0)
  assert.deepEqual(await readFile(next), bytes)
  assert.deepEqual(await readFile(previous), wrong)
})

test('跨平台仅解析安全的相对引用，损坏路径、链接和异系统绝对路径不会被采用', async (t) => {
  const { first, moved, library, add, reopen } = await fixture(t)
  await mkdir(join(first, '相册'))
  const photo = await add(join('相册', '夜景.png'))
  library.save(content([photo]))
  await library.close()
  await rename(first, moved)
  const current = reopen(moved)
  const windows = process.platform !== 'win32'
  const source = windows ? 'F:\\照片\\相册\\夜景.png' : '/media/照片/相册/夜景.png'
  current.db.prepare('UPDATE photos SET original=?').run(source)
  current.db.prepare('UPDATE original_platform_v1 SET platform=?').run(windows ? 'win32' : 'linux')
  const original = join(moved, '相册', photo.name)
  assert.equal(current.original(photo.id), original)
  const change = current.db.prepare('UPDATE original_paths_v1 SET relative=?')
  for (const link of [original, '../相册/../相册/夜景.png', '//host/相册/夜景.png', '相册\\夜景.png',
    'C:/相册/夜景.png', '相册/./夜景.png', '相册//夜景.png', '相册/副本.png']) {
    change.run(link)
    assert.equal(current.originalAvailable(photo.id), false)
  }
  change.run('相册/夜景.png')
  const hidden = join(moved, 'other')
  await rename(join(moved, '相册'), hidden)
  await symlink(hidden, join(moved, '相册'), process.platform === 'win32' ? 'junction' : 'dir')
  assert.equal(current.originalAvailable(photo.id), false)
})

test('备份记录已移动的原片候选，不改源文件，完整性校验仍然生效', async (t) => {
  const { first, moved, archive, file, library, add, reopen } = await fixture(t)
  const photo = await add('雪.jpg')
  library.save(content([photo]))
  await library.close()
  await rename(first, moved)
  await cp(file(moved), file(archive))
  const copy = reopen(archive)
  assert.equal(copy.originalAvailable(photo.id), false)
  buildOriginalPaths(copy.db, file(archive), file(moved))
  const candidate = join(moved, photo.name)
  assert.equal(copy.original(photo.id), candidate)
  await writeFile(candidate, wrong)
  assert.equal(copy.originalAvailable(photo.id), false)
})

test('选择文件夹按内容批量恢复离线原片和副本，跳过错片和旧记录，移动后可再次打开', async (t) => {
  const { first, moved, archive, library, add, reopen } = await fixture(t)
  const a = await add('a.jpg')
  const b = await add('b.jpg')
  const c = await add('c.jpg')
  const legacy = await add('old.jpg', false)
  const copy = { ...b, id: library.copy(b.id), copyOf: b.id }
  library.save(content([a, b, copy, c, legacy]))
  await mkdir(moved)
  for (const item of [a, b, c]) await rename(join(first, item.name), join(moved, item.name))
  await writeFile(join(first, a.name), wrong)
  await writeFile(join(moved, c.name), wrong)
  let confirmed = false
  const folder = chooseOriginal(moved, box => {
    confirmed = true
    assert.equal(box.checkboxChecked, true)
  }, true)
  const result = await library.relocate(a.id, {
    ...folder,
    showOpenDialog(_win: unknown, options: { properties: string[] }) {
      assert.ok(options.properties.includes('openDirectory'))
      return folder.showOpenDialog()
    },
  }, undefined, undefined, true)
  assert.ok(confirmed)
  assert.deepEqual(result, { status: 'ok', originals: 2, photos: 3, skipped: 1, verified: true })
  assert.equal(library.originalAvailable(legacy.id), false)
  assert.equal(library.originalAvailable(c.id), false)
  assert.deepEqual(await readFile(join(first, a.name)), wrong)
  assert.equal((await library.relocate(legacy.id, chooseOriginal(join(first, legacy.name)))).verified, false)
  await library.close()
  await rename(first, join(archive, '旧盘'))
  await rename(moved, join(archive, '新盘'))
  const current = reopen(join(archive, '旧盘'))
  for (const item of [a, b, copy]) assert.equal(current.original(item.id), join(archive, '新盘', item.name))
  assert.equal(current.original(legacy.id), join(archive, '旧盘', legacy.name))
})

test('确认期间项目盘已更换时不向旧句柄提交重定位', async (t) => {
  let attached = true
  const { first, moved, library, add } = await fixture(t, () => {
    if (!attached) throw Error('离线')
  })
  const photo = await add('photo.png')
  library.save(content([photo]))
  const before = join(first, photo.name)
  const after = join(moved, photo.name)
  await mkdir(moved)
  await rename(before, after)
  const result = await library.relocate(photo.id, chooseOriginal(after, () => { attached = false }))
  assert.equal(result.status, 'failed')
  assert.equal(library.db.prepare('SELECT original FROM photos').get().original, before)
  assert.deepEqual(await readFile(after), bytes)
})
