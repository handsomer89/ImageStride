import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import fs, { mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { createExporter } from '../../desktop/exports.cjs'

// Two synthetic pixels (red and blue) encoded as baseline JPEG and PNG.
const jpeg = Buffer.from(
  '/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAMCAgMCAgMDAwMEAwMEBQgFBQQEBQoHBwYIDAoMDAsKCwsNDhIQDQ4RDgsLEBYQERMUFRUVDA8XGBYUGBIUFRT/2wBDAQMEBAUEBQkFBQkUDQsNFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBT/wAARCAABAAIDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwD4H8Q/8h/Uv+vmX/0M0UUV/ptkP/Ipwn/XuH/pKPAzr/kZ4r/r5P8A9KZ//9k=',
  'base64',
)
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAAAXNSR0IArs4c6QAAAARnQU1BAACxjwv8YQUAAAAJcEhZcwAADsMAAA7DAcdvqGQAAAAOSURBVBhXY/jPwABC/wEP+QP98+IdQAAAAABJRU5ErkJggg==',
  'base64',
)

async function setup(t: TestContext) {
  const temp = await realpath(tmpdir())
  const root = await realpath(await mkdtemp(join(temp, 'imagestride-export-')))
  t.after(async () => {
    assert.equal(dirname(root), temp)
    assert.match(basename(root), /^imagestride-export-\w+$/)
    await rm(root, { recursive: true })
  })
  const folder = join(root, '成片')
  const other = join(root, '原片')
  await mkdir(folder)
  await mkdir(other)
  const window = {}
  const opened: string[] = []
  let chosen: string | null = folder
  const exporter = createExporter({
    window,
    dialog: {
      async showOpenDialog(owner: object, options: { properties: string[] }) {
        assert.equal(owner, window)
        assert.deepEqual(options.properties, ['openDirectory'])
        return { canceled: !chosen, filePaths: chosen ? [chosen] : [] }
      },
    },
    shell: {
      async openPath(path: string) {
        opened.push(path)
        return ''
      },
    },
  })
  return {
    ...exporter,
    folder,
    other,
    opened,
    choose: (path: string | null) => {
      chosen = path
    },
  }
}

test('原生导出仅允许选择的目录，取消不授权其他路径，切换后旧目录失效', async (t) => {
  const e = await setup(t)
  e.choose(null)
  assert.equal(await e.pickExportFolder(), null)
  await assert.rejects(e.writeExport(e.folder, '照片.jpg', jpeg))
  await assert.rejects(e.revealExport(e.folder))
  e.choose(e.folder)
  assert.equal(await e.pickExportFolder(), e.folder)
  await e.revealExport(e.folder)
  e.choose(e.other)
  await e.pickExportFolder()
  await assert.rejects(e.writeExport(e.folder, '照片.jpg', jpeg))
  await assert.rejects(e.revealExport(e.folder))
  assert.deepEqual(e.opened, [e.folder])
  assert.deepEqual(await readdir(e.folder), [])
})

test('JPEG 同名并发写入自动编号，不覆盖已有文件，PNG 保留原始字节', async (t) => {
  const e = await setup(t)
  const dir = await e.pickExportFolder()
  await writeFile(join(dir, '照片.jpg'), '原始文件')
  const results = await Promise.all([1, 2, 3].map(() => e.writeExport(dir, '照片.jpg', new Uint8Array(jpeg))))
  assert.deepEqual(results.sort(), ['照片_2.jpg', '照片_3.jpg', '照片_4.jpg'])
  assert.equal(await readFile(join(dir, '照片.jpg'), 'utf8'), '原始文件')
  for (const name of results) assert.deepEqual(await readFile(join(dir, name)), jpeg)
  assert.equal(await e.writeExport(dir, '中文.PNG', png), '中文.PNG')
  assert.deepEqual(await readFile(join(dir, '中文.PNG')), png)
})

test('拒绝路径、设备名、替代数据流、扩展名不匹配和图像截断', async (t) => {
  const e = await setup(t)
  const dir = await e.pickExportFolder()
  for (const name of [
    '../../bad.png',
    '..\\bad.png',
    'a/b.png',
    'C:\\bad.png',
    '\\\\server\\bad.png',
    'file:stream.png',
    'NUL.png',
    'com1.png',
    'LPT².png',
    'CON .extra.png',
    'x\0.png',
    'a.png.exe',
    'a.jpg',
    'a.png ',
    null,
  ])
    await assert.rejects(e.writeExport(dir, name, png))
  for (const bytes of [null, [1, 2], {}, png, jpeg.subarray(0, -2), Buffer.from('ffd8ffd9', 'hex')])
    await assert.rejects(e.writeExport(dir, 'x.jpeg', bytes))
  const damaged = Buffer.from(png)
  damaged[34] ^= 1
  for (const bytes of [damaged, png.subarray(0, -4), jpeg])
    await assert.rejects(e.writeExport(dir, 'x.png', bytes))
  assert.deepEqual(await readdir(dir), [])
})

test('用户选择后目录被替换或改为链接时拒绝写入和打开', async (t) => {
  const e = await setup(t)
  const dir = await e.pickExportFolder()
  await rename(dir, dir + '-old')
  await mkdir(dir)
  await assert.rejects(e.writeExport(dir, 'x.png', png))
  await assert.rejects(e.revealExport(dir))
  await t.test('目录链接不能作为授权目录的替身', async (child) => {
    await rename(dir, dir + '-new')
    try {
      await symlink(e.other, dir, process.platform === 'win32' ? 'junction' : 'dir')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EPERM') return child.skip('当前环境不支持创建目录链接')
      throw error
    }
    await assert.rejects(e.writeExport(dir, 'x.png', png))
    await assert.rejects(e.revealExport(dir))
    assert.deepEqual(await readdir(e.other), [])
  })
})

test('POSIX 导出为中文和表情保留扩展名与同名序号，逐码点限制 UTF-8 长度，权限仅限当前账号', {
  skip: process.platform === 'win32',
}, async (t) => {
  const e = await setup(t)
  const dir = await e.pickExportFolder()
  const name = '中' + '📷'.repeat(79) + '.png'
  const first = await e.writeExport(dir, name, png)
  const second = await e.writeExport(dir, name, png)
  assert.equal(first, '中' + '📷'.repeat(62) + '.png')
  assert.equal(second, '中' + '📷'.repeat(61) + '_2.png')
  for (const file of [first, second]) {
    assert.ok(Buffer.byteLength(file) <= 255)
    assert.deepEqual(await readFile(join(dir, file)), png)
    assert.equal((await stat(join(dir, file))).mode & 0o777, 0o600)
  }
  await assert.rejects(e.writeExport(dir, '\ud800.png', png))
})

test('原生导出选取器返回网络或外系统路径时不会解析或授权', async (t) => {
  const e = await setup(t)
  const real = t.mock.method(fs, 'realpath', async () => { throw Error('unexpected probe') })
  for (const path of ['//server/share', '\\\\server\\share', '../photos',
    process.platform === 'win32' ? '/home/pictures' : 'Z:\\pictures']) {
    e.choose(path)
    await assert.rejects(e.pickExportFolder(), /请选择文件夹/)
  }
  assert.equal(real.mock.callCount(), 0)
  real.mock.restore()
  assert.deepEqual(e.opened, [])
})

import { writeBlob } from '../../src/features/export/writeBlob.ts'
import { tiffHeader } from '../../desktop/export-color.mjs'

test('分块发布 16 位 TIFF，不覆盖，取消和磁盘写入失败清理临时文件', async t => {
  const e = await setup(t)
  const folder = await e.pickExportFolder()
  const pixels = new Uint16Array(1600 * 1000 * 3)
  for (let i = 0; i < pixels.length; i++) pixels[i] = i
  const file = new Blob([tiffHeader(1600, 1000), pixels])
  const controller = new AbortController()
  await writeFile(join(folder, 'test.tiff'), 'kept')
  const blocks: number[] = []
  const host = { ...e, writePart: async (part: { op: string; bytes?: Uint8Array }) => {
    if (part.bytes) blocks.push(part.bytes.byteLength)
    return e.writePart(part)
  } }
  const name = await writeBlob(host, folder, 'test.tiff', file, controller.signal)
  assert.equal(name, 'test_2.tiff')
  assert.deepEqual(await readFile(join(folder, name)), Buffer.from(await file.arrayBuffer()))
  assert.equal(await readFile(join(folder, 'test.tiff'), 'utf8'), 'kept')
  assert.ok(blocks.length === 3 && Math.max(...blocks) <= 4 * 1024 ** 2)
  const interrupt = { ...host, writePart: async (part: { op: string }) => {
    const result = await host.writePart(part)
    if (part.op === 'append') controller.abort()
    return result
  } }
  await assert.rejects(writeBlob(interrupt, folder, 'test.tiff', file, controller.signal), { name: 'AbortError' })
  const open = fs.open.bind(fs)
  t.mock.method(fs, 'open', async (path: string, flags: string, mode: number) => {
    const handle = await open(path, flags, mode)
    if (path.endsWith('.part')) handle.writeFile = async () => { throw Error('ENOSPC') }
    return handle
  })
  await assert.rejects(writeBlob(host, folder, 'test.tiff', file, new AbortController().signal), /磁盘空间/)
  assert.deepEqual((await readdir(folder)).sort(), ['test.tiff', 'test_2.tiff'])
})

test('分块校验跨边界 PNG CRC 和 JPEG 标记，错误序列、截断或进程关闭均不发布', async t => {
  const e = await setup(t)
  const folder = await e.pickExportFolder()
  async function publish(name: string, bytes: Buffer) {
    const id = await e.writePart({ op: 'open', folder, name, size: bytes.length })
    for (let at = 0; at < bytes.length; at += 7)
      await e.writePart({ op: 'append', id, bytes: bytes.subarray(at, at + 7) })
    return e.writePart({ op: 'finish', id })
  }
  assert.equal(await publish('a.png', png), 'a.png')
  assert.equal(await publish('b.jpg', jpeg), 'b.jpg')
  const bad = Buffer.from(png)
  bad[25] ^= 2
  await assert.rejects(publish('a.png', bad))
  await assert.rejects(publish('a.png', Buffer.concat([png, png])))
  await assert.rejects(publish('b.jpg', jpeg.subarray(0, -1)))
  const start = () => e.writePart({ op: 'open', folder, name: 'a.png', size: png.length })
  const id = await start()
  await assert.rejects(e.writePart({ op: 'finish', id: 'wrong' }))
  await assert.rejects(e.writePart({ op: 'finish', id }))
  await start()
  await e.close()
  assert.deepEqual((await readdir(folder)).sort(), ['a.png', 'b.jpg'])
})
