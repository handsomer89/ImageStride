import assert from 'node:assert/strict'
import fs from 'node:fs'
import { mkdtemp, mkdir, realpath, writeFile, readFile, rename, cp, rm, symlink, link, unlink } from 'node:fs/promises'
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

test('独立项目在导入时跳过硬链接和目录联接，普通原片仍可重试，旧库行为不变', async t => {
  const { first, archive, library, add } = await fixture(t)
  const photo = await add('原片.jpg', false)
  const file = join(first, photo.name), alias = join(archive, photo.name)
  await link(file, alias)
  await assert.rejects(library.read(photo.id), /普通照片文件/)
  const [fromFolder] = await library.scan([archive])
  await assert.rejects(library.read(fromFolder.id), /普通照片文件/)
  const legacy = openLibrary(':memory:', { rawExtensions: [] })
  try {
    const [item] = await legacy.scan([file])
    assert.deepEqual(await legacy.read(item.id), bytes)
  } finally { await legacy.close() }
  await unlink(alias)
  const folderLink = join(archive, '链接')
  await symlink(first, folderLink, process.platform === 'win32' ? 'junction' : 'dir')
  const [linked] = await library.scan([join(folderLink, photo.name)])
  await assert.rejects(library.read(linked.id), /普通照片文件/)
  assert.deepEqual(await library.read(photo.id), bytes)
  const copy = { ...photo, id: library.copy(photo.id), copyOf: photo.id }
  library.save(content([photo, copy]))
  assert.deepEqual(await library.read(copy.id), bytes)
  assert.deepEqual(await readFile(file), bytes)
})

test('独立项目的硬链接 RAW 在索引、完整解码和线性读取之前即被拒绝', async t => {
  const { first, archive } = await fixture(t)
  const photo = join(first, '相机.nef')
  await writeFile(photo, Buffer.alloc(512 * 1024))
  await link(photo, join(archive, '链接.nef'))
  const unexpected = () => assert.fail('不应解码链接指向的照片')
  const lib = openLibrary(':memory:', {
    rawExtensions: ['nef'], indexRaw: unexpected, decodeRaw: unexpected, decodeRawLinear: unexpected,
  }, false, undefined, { project: true })
  try {
    const [item] = await lib.scan([photo])
    await assert.rejects(lib.photoIndex(item.id), /普通照片文件/)
    await assert.rejects(lib.read(item.id), /普通照片文件/)
    await assert.rejects(lib.readRawLinear(item.id, {}), /普通照片文件/)
  } finally { await lib.close() }
})

test('RAW 生成索引期间新增硬链接时不入库，解除后可重新导入', async t => {
  const { first, archive } = await fixture(t)
  const file = join(first, '导入.nef'), alias = join(archive, '导入.nef')
  await writeFile(file, Buffer.alloc(512 * 1024))
  let firstRead = true
  const lib = openLibrary(':memory:', {
    rawExtensions: ['nef'],
    async indexRaw() {
      if (firstRead) await link(file, alias)
      firstRead = false
      return { width: 1, height: 1 }
    },
  }, false, undefined, { project: true })
  try {
    const [photo] = await lib.scan([file])
    await assert.rejects(lib.photoIndex(photo.id), /导入期间发生了变化/)
    await unlink(alias)
    assert.equal((await lib.photoIndex(photo.id)).width, 1)
    lib.save(content([{ ...photo, thumb }]))
    assert.equal(lib.original(photo.id), file)
  } finally { await lib.close() }
})

test('索引后保存前拒绝同大小错片，恢复后仍按首次抽样关联', async t => {
  const { first } = await fixture(t)
  const file = join(first, '待保存.nef')
  const lib = openLibrary(':memory:', {
    rawExtensions: ['nef'],
    indexRaw: async () => ({ width: 12, height: 8, thumb }),
    decodeRawLinear: async () => ({ width: 12, height: 8 }),
  }, false, undefined, { project: true })
  t.after(() => lib.close())
  await writeFile(file, bytes)
  const [photo] = await lib.scan([file])
  const index = await lib.photoIndex(photo.id)
  assert.ok(index)
  await writeFile(file, wrong)
  await assert.rejects(lib.readRawLinear(photo.id), /导入期间发生了变化/)
  await assert.rejects(lib.photoIndex(photo.id), /导入期间发生了变化/)
  await writeFile(file, bytes)
  lib.save(content([{ ...photo, ...index }]))
  assert.equal(lib.original(photo.id), file)
})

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
  const later = Date.now() + 10_000
  const clock = t.mock.method(Date, 'now', () => later)
  assert.equal(current.original(photo.id), next)
  assert.equal(current.original(copy.id), next)
  assert.equal(reads, 48 * 1024, '副本共用固定抽样')
  clock.mock.restore()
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

test('已保存的普通照片复用定位时的文件状态，读取中同内容替换仍被拒绝', async t => {
  const { first, archive, library, add } = await fixture(t)
  const photo = await add('选片.png')
  library.save(content([photo]))
  const file = join(first, photo.name)
  const stats = t.mock.method(fs.promises, 'stat')
  const checks = t.mock.method(fs, 'lstatSync')
  assert.ok(bytes.equals(await library.read(photo.id)))
  assert.equal(checks.mock.calls.filter(c => c.arguments[0] === file).length, 2)
  assert.equal(stats.mock.calls.filter(c => c.arguments[0] === file).length, 0)

  const read = fs.promises.readFile
  t.mock.method(fs.promises, 'readFile', async (...args: unknown[]) => {
    const data = await Reflect.apply(read, fs.promises, args)
    if (args[0] === file) {
      await rename(file, join(archive, photo.name))
      await writeFile(file, bytes)
    }
    return data
  })
  await assert.rejects(library.read(photo.id), /未找到原片/)
})

test('同一时间片内同尺寸错片和恢复都要重新抽样，副本不复用过期结果', async t => {
  const { first, library, add } = await fixture(t)
  const photo = await add('还原.jpg')
  const copy = { ...photo, id: library.copy(photo.id), copyOf: photo.id }
  library.save(content([photo, copy]))
  const file = join(first, photo.name)
  // A coarse filesystem clock can give an in-place rewrite both the
  // same mtime and the same ctime. Keep the real file ID and size.
  const stamp = BigInt(Date.now()) * 1_000_000n
  let now = Number(stamp / 1_000_000n)
  t.mock.method(Date, 'now', () => now)
  for (const method of ['lstatSync', 'fstatSync'] as const) {
    const stat = fs[method]
    t.mock.method(fs, method, (...args: unknown[]) => {
      const result = Reflect.apply(stat, fs, args)
      if (result?.size === BigInt(bytes.length))
        Object.assign(result, { mtimeNs: stamp, ctimeNs: stamp })
      return result
    })
  }
  assert.equal(library.original(copy.id), file)
  await writeFile(file, wrong)
  assert.equal(library.originalAvailable(photo.id), false)
  await writeFile(file, bytes)
  now += 10_000
  assert.ok(bytes.equals(await library.read(copy.id)))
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

test('再次备份时保留首份备份的原片位置，虚拟副本仍可读且拒绝同名错片', async (t) => {
  const { root, first, moved, archive, file, library, add, reopen } = await fixture(t)
  const photo = await add('雪.jpg')
  const alias = { ...photo, id: library.copy(photo.id), name: '副本.jpg', copyOf: photo.id }
  library.save(content([photo, alias]))
  await library.close()
  await rename(first, moved)
  await cp(file(moved), file(archive))
  const backup = reopen(archive)
  buildOriginalPaths(backup.db, file(archive), file(moved))
  await backup.close()
  const next = join(root, '第二份备份')
  await mkdir(next)
  await cp(file(archive), file(next))
  const copy = reopen(next)
  buildOriginalPaths(copy.db, file(next), file(archive))
  const candidate = join(moved, photo.name)
  assert.equal(copy.original(photo.id), candidate)
  assert.equal(copy.original(alias.id), candidate)
  await writeFile(candidate, wrong)
  assert.equal(copy.originalAvailable(photo.id), false)
  assert.equal(copy.originalAvailable(alias.id), false)
  // The original may also have travelled with the first backup.
  const relocated = join(archive, photo.name)
  await writeFile(relocated, bytes)
  assert.equal(copy.original(photo.id), relocated)
  assert.equal(copy.original(alias.id), relocated)
  const change = copy.db.prepare('UPDATE original_paths_v1 SET fallback=?,platform=? WHERE id=?')
  const other = join(archive, '别名.jpg')
  await writeFile(other, bytes)
  for (const input of ['[', [other, null], Array(100).fill(relocated)]) {
    change.run(typeof input === 'string' ? input : JSON.stringify(input), process.platform, photo.id)
    assert.equal(copy.originalAvailable(photo.id), false)
  }
  change.run(JSON.stringify([relocated]), process.platform === 'win32' ? 'linux' : 'win32', photo.id)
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
