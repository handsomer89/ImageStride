import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { constants } from 'node:fs'
import fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, sep } from 'node:path'
import test, { type TestContext } from 'node:test'
import { openLibrary } from '../../desktop/library.cjs'
import { sampleBytes } from '../../desktop/originals/sample.cjs'

const thumb = 'data:image/png;base64,AA=='
const contents = Buffer.alloc(240_000, 24)
function project(photos: unknown[], other: unknown[] = []) {
  return {
    active: 'a',
    projects: [
      { id: 'a', photos },
      { id: 'b', photos: other },
    ],
  }
}
type Question = { detail: string; checkboxLabel?: string; checkboxChecked?: boolean; defaultId: number }
function choose(file: string, confirm?: (options: Question) => Promise<void> | void, batch = false) {
  return {
    async showOpenDialog() {
      return { canceled: false, filePaths: [file] }
    },
    async showMessageBox(_window: unknown, options: Question) {
      await confirm?.(options)
      return { response: 0, checkboxChecked: batch }
    },
  }
}

async function fixture(t: TestContext) {
  const temp = await fs.realpath(tmpdir())
  const root = await fs.realpath(await fs.mkdtemp(join(temp, 'stride-relink-')))
  const before = join(root, '原片')
  const after = join(root, '新位置')
  await fs.mkdir(before)
  await fs.mkdir(after)
  const file = join(root, 'catalog.sqlite3')
  let decodes = 0
  const open = () =>
    openLibrary(file, {
      rawExtensions: ['nef'],
      async decodeRaw(_path: string, _level: number, notify: (data: object) => void) {
        notify({ model: 'camera-' + ++decodes })
        return Buffer.from('raw')
      },
    })
  let lib = open()
  const db = new DatabaseSync(file)
  t.after(async () => {
    db.close()
    lib.close()
    assert.equal(dirname(root), temp)
    assert.match(basename(root), /^stride-relink-[a-z0-9]+$/i)
    assert.equal(await fs.realpath(root), root)
    await fs.rm(root, { recursive: true, force: true })
  })
  async function add(name: string, folder = before, read = true) {
    const path = join(folder, name)
    await fs.writeFile(path, contents)
    const [item] = await lib.scan([path])
    if (read) await lib.read(item.id)
    return { ...item, thumb }
  }
  const reopen = () => {
    lib.close()
    lib = open()
    return lib
  }
  const samples = () => db.prepare('SELECT id,size,digest FROM original_samples_v1 ORDER BY id').all()
  return { before, after, add, lib, db, reopen, samples, root }
}

test('新导入只保存独立抽样记录，识别同名同大小的错片，目录与 IPC 不带抽样或路径', async (t) => {
  const { lib, add, before, after, samples, reopen } = await fixture(t)
  const image = await add('夏日.png')
  lib.save(project([image]))
  const stamp = sampleBytes(contents)
  assert.deepEqual({ ...samples()[0] }, { id: image.id, ...stamp })
  const db = reopen()
  const data = JSON.stringify(db.loadTransfer())
  assert.ok(!data.includes(stamp.digest) && !data.includes('原片'))
  const target = join(after, image.name)
  const old = join(before, image.name)
  await fs.rename(old, target)
  let prompts = 0
  for (const i of [0, Math.floor(contents.length / 2), contents.length - 1, contents.length]) {
    const other = i === contents.length ? Buffer.from('small') : Buffer.from(contents)
    if (i < contents.length) other[i] ^= 0xff
    await fs.writeFile(target, other)
    const result = await db.relocate(
      image.id,
      choose(target, () => {
        prompts++
      }),
    )
    assert.equal(result.status, 'failed')
    assert.match(result.message, /抽样/)
    assert.ok(!result.message.includes(after))
    assert.equal(db.original(image.id), old)
  }
  assert.equal(prompts, 0)
  await fs.writeFile(target, contents)
  const success = await db.relocate(image.id, choose(target))
  assert.deepEqual(success, { status: 'ok', originals: 1, photos: 1, verified: true, skipped: 0 })
  assert.equal(db.original(image.id), target)
  assert.deepEqual(await fs.readFile(target), contents)
  db.save(project([]))
  assert.equal(samples().length, 0)
})

test('重命名副本后仍按真实原片名找回，移除源记录和重启不会改变磁盘文件', async (t) => {
  const { lib, add, before, after, reopen } = await fixture(t)
  const photo = await add('练习.NEF')
  lib.save(project([photo]))
  const copy = {
    ...photo,
    id: lib.copy(photo.id),
    copyOf: photo.id,
    sourceName: photo.name,
    name: '试片.NEF',
  }
  lib.save(project([photo, copy]))
  const renamed = { ...copy, name: '暖灯婚宴精修.NEF' }
  lib.save(project([renamed]))
  const db = reopen()
  const original = join(before, photo.name)
  assert.equal(db.original(copy.id), original)
  assert.equal(db.load().projects[0].photos[0].name, renamed.name)
  assert.deepEqual(await fs.readdir(before), [photo.name])
  const relocated = join(after, photo.name)
  await fs.rename(original, relocated)
  const alias = join(after, renamed.name)
  await fs.copyFile(relocated, alias)
  assert.equal((await db.relocate(copy.id, choose(alias))).status, 'failed')
  assert.equal(db.original(copy.id), original)
  assert.equal((await db.relocate(copy.id, choose(relocated))).status, 'ok')
  assert.equal(db.original(copy.id), relocated)
  assert.equal(db.load().projects[0].photos[0].name, renamed.name)
  assert.deepEqual(await fs.readFile(relocated), contents)
})

test('移动文件夹时先征得同意，只读同项目同目录缺失项，保留错片、异目录、其他项目和仍在原处的记录', async (t) => {
  const { lib, add, before, after, samples, root, reopen } = await fixture(t)
  const a = await add('a.jpg')
  const b = await add('b.NEF')
  const c = await add('c.jpg')
  const missing = await add('缺失.png')
  const wrong = await add('错片.png')
  const hidden = await add('other.jpg')
  const separate = await add('folder.jpg', root)
  const legacy = await add('old.png', before, false)
  lib.save(project([a, b, c, missing, wrong, separate, legacy], [hidden]))
  const copy = { ...a, id: lib.copy(a.id) }
  const copyB = { ...b, id: lib.copy(b.id) }
  const live = project([a, b, c, missing, wrong, separate, legacy, copy, copyB], [hidden])
  lib.save(live)
  assert.equal(samples().length, 9)
  const db = reopen()
  for (const row of [a, b, wrong, missing, hidden, legacy])
    await fs.rename(join(before, row.name), join(after, row.name))
  await fs.rename(join(root, separate.name), join(after, separate.name))
  await fs.writeFile(join(after, wrong.name), Buffer.alloc(contents.length, 0))
  await fs.rename(join(after, missing.name), join(after, 'renamed.png'))
  await fs.copyFile(join(before, c.name), join(after, c.name))
  const first = join(after, a.name)
  const opened = new Set<string>()
  const originalOpen = fs.open
  const mock = t.mock.method(fs, 'open', async (path: string, flags: number) => {
    opened.add(path)
    assert.equal(flags & (constants.O_RDWR | constants.O_WRONLY), 0)
    return originalOpen(path, flags)
  })
  let approved = false
  const result = await db.relocate(
    copy.id,
    choose(
      first,
      (box) => {
        assert.match(box.checkboxLabel!, /4 张/)
        assert.equal(box.checkboxChecked, false)
        assert.deepEqual([...opened], [first])
        approved = true
      },
      true,
    ),
  )
  mock.mock.restore()
  assert.ok(approved)
  assert.deepEqual(result, { status: 'ok', verified: true, originals: 2, photos: 4, skipped: 3 })
  assert.deepEqual(opened, new Set([first, join(after, b.name), join(after, wrong.name)]))
  for (const row of [a, copy]) assert.equal(db.original(row.id), first)
  for (const row of [b, copyB]) assert.equal(db.original(row.id), join(after, b.name))
  for (const row of [c, wrong, missing, hidden, legacy])
    assert.equal(db.original(row.id), join(before, row.name))
  assert.equal(db.original(separate.id), join(root, separate.name))
  assert.deepEqual(await fs.readFile(join(after, wrong.name)), Buffer.alloc(contents.length))
  const again = reopen()
  assert.equal(again.original(copy.id), first)
  assert.equal(again.original(b.id), join(after, b.name))
})

test('RAW 首次导入额外读取至多 48 KiB，副本继承摘要，重新定位后互相复用新解码', async (t) => {
  const { lib, add, before, after, samples } = await fixture(t)
  let read = 0
  const open = fs.open
  const spy = t.mock.method(fs, 'open', async (file: string, flags: number) => {
    const handle = await open(file, flags)
    const actual = handle.read.bind(handle)
    t.mock.method(handle, 'read', async (buffer: Buffer, start: number, n: number, offset: number) => {
      const result = await actual(buffer, start, n, offset)
      read += result.bytesRead
      return result
    })
    return handle
  })
  const a = await add('旅拍.nef')
  assert.equal(read, 48 * 1024)
  await lib.read(a.id)
  assert.equal(read, 48 * 1024)
  spy.mock.restore()
  const copy = { ...a, id: lib.copy(a.id) }
  lib.save(project([a, copy]))
  assert.equal(samples()[0].digest, sampleBytes(contents).digest)
  assert.equal(samples()[1].digest, samples()[0].digest)
  assert.equal(lib.cameraInfo(copy.id).model, 'camera-1')
  const next = join(after, a.name)
  await fs.rename(join(before, a.name), next)
  const result = await lib.relocate(a.id, choose(next))
  assert.equal(result.photos, 2)
  for (const row of [a, copy]) {
    assert.equal(lib.cameraInfo(row.id), undefined)
    assert.equal(lib.original(row.id), next)
  }
  await Promise.all([lib.read(a.id), lib.read(copy.id)])
  assert.equal(lib.cameraInfo(a.id).model, 'camera-2')
  assert.equal(lib.cameraInfo(copy.id).model, 'camera-2')
  lib.save(project([a]))
  assert.equal(samples().length, 1)
  lib.save(project([a, copy]))
  assert.equal(samples().length, 2)
  assert.equal(lib.original(copy.id), next)
})

test('旧库不回填未知内容，明确警告后只重新定位当前一张，今后按新样本验证', async (t) => {
  const { lib, add, before, after, samples, db, reopen } = await fixture(t)
  const a = await add('a.jpg')
  const b = await add('b.jpg')
  const copy = { ...a, id: lib.copy(a.id) }
  lib.save(project([a, b, copy]))
  db.exec('DROP TABLE original_samples_v1')
  const catalog = reopen()
  await catalog.read(a.id)
  assert.equal(samples().length, 0)
  for (const item of [a, b]) await fs.rename(join(before, item.name), join(after, item.name))
  const moved = join(after, a.name)
  let warned = false
  const result = await catalog.relocate(
    a.id,
    choose(
      moved,
      (box) => {
        assert.match(box.detail, /无法核对/)
        assert.equal(box.defaultId, 1)
        assert.equal(box.checkboxLabel, undefined)
        warned = true
      },
      true,
    ),
  )
  assert.ok(warned)
  assert.deepEqual(result, { status: 'ok', originals: 1, photos: 1, verified: false, skipped: 0 })
  assert.equal(catalog.original(a.id), moved)
  assert.equal(catalog.original(copy.id), join(before, copy.name))
  assert.equal(catalog.original(b.id), join(before, b.name))
  assert.equal(samples().length, 1)
  assert.equal(samples()[0].id, a.id)
  await fs.rename(moved, join(after, 'elsewhere.jpg'))
  await fs.writeFile(join(before, a.name), Buffer.alloc(contents.length))
  assert.equal((await catalog.relocate(a.id, choose(join(before, a.name)))).status, 'failed')
})

test('取消、非当前项目、原位置仍在、异名和路径越界都不写入', async (t) => {
  const { lib, add, before, after, samples } = await fixture(t)
  const a = await add('a.jpg')
  const other = await add('b.jpg')
  lib.save(project([a], [other]))
  const old = join(before, a.name)
  const next = join(after, a.name)
  const original = samples()
  await fs.copyFile(old, next)
  let opened = false
  const cancel = {
    async showOpenDialog() {
      opened = true
      return { canceled: true }
    },
  }
  for (const id of [other.id, {}, null, 'unknown', old])
    assert.equal((await lib.relocate(id, cancel)).status, 'failed')
  assert.equal(opened, false)
  assert.equal((await lib.relocate(a.id, cancel)).status, 'cancelled')
  assert.equal((await lib.relocate(a.id, choose(next))).status, 'failed')
  await fs.rename(old, join(before, 'moved.jpg'))
  for (const path of ['a.jpg', join(after, other.name), after + sep + '..' + sep + '新位置' + sep + a.name])
    assert.equal((await lib.relocate(a.id, choose(path))).status, 'failed')
  assert.equal(
    (
      await lib.relocate(a.id, {
        ...choose(next),
        showMessageBox: async () => ({ response: 1, checkboxChecked: true }),
      })
    ).status,
    'cancelled',
  )
  assert.equal(lib.original(a.id), old)
  assert.deepEqual(samples(), original)
})

test('拒绝目录联接、硬链和选定后换掉的文件，位置不变', async (t) => {
  const { lib, add, before, after, root } = await fixture(t)
  const a = await add('a.jpg')
  lib.save(project([a]))
  const old = join(before, a.name)
  const moved = join(after, a.name)
  await fs.rename(old, moved)
  const alias = join(root, 'shortcut')
  await fs.symlink(after, alias, process.platform === 'win32' ? 'junction' : 'dir')
  assert.equal((await lib.relocate(a.id, choose(join(alias, a.name)))).status, 'failed')
  await fs.unlink(alias)
  const hard = join(after, 'hard.jpg')
  await fs.link(moved, hard)
  assert.equal((await lib.relocate(a.id, choose(moved))).status, 'failed')
  await fs.unlink(hard)
  const changed = await lib.relocate(
    a.id,
    choose(moved, async () => {
      await fs.rename(moved, join(after, 'replaced.jpg'))
      await fs.writeFile(moved, contents)
    }),
  )
  assert.equal(changed.status, 'failed')
  assert.equal(lib.original(a.id), old)
})

test('确认期间切换项目、原片重新出现或写入时有一项失败，整批不改动', async (t) => {
  const { lib, add, before, after, db } = await fixture(t)
  const a = await add('a.jpg')
  const b = await add('b.jpg')
  const live = project([a, b])
  lib.save(live)
  for (const item of [a, b]) await fs.rename(join(before, item.name), join(after, item.name))
  const moved = join(after, a.name)
  const changeProject = choose(moved, () => lib.save({ ...live, active: 'b' }), true)
  assert.equal((await lib.relocate(a.id, changeProject)).status, 'failed')
  lib.save(live)
  const restore = choose(moved, async () => fs.copyFile(moved, join(before, a.name)), true)
  assert.equal((await lib.relocate(a.id, restore)).status, 'failed')
  await fs.rename(join(before, a.name), join(before, 'restore.jpg'))
  db.exec(
    "CREATE TRIGGER fail BEFORE UPDATE OF original ON photos WHEN NEW.original LIKE '%b.jpg' BEGIN SELECT RAISE(ROLLBACK,'abort'); END",
  )
  const failed = await lib.relocate(a.id, choose(moved, undefined, true))
  assert.equal(failed.status, 'failed')
  for (const item of [a, b]) assert.equal(lib.original(item.id), join(before, item.name))
  db.exec('DROP TRIGGER fail')
  const single = await lib.relocate(a.id, choose(moved))
  assert.deepEqual(single, { status: 'ok', originals: 1, photos: 1, verified: true, skipped: 0 })
  assert.equal(lib.original(b.id), join(before, b.name))
})
