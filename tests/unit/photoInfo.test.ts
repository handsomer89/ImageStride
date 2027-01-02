import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { openLibrary } from '../../desktop/library.cjs'
import { jpegWithExif } from '../fixtures/photo-exif.mjs'
import { chooseOriginal } from '../fixtures/relocation.ts'

const camera = { make: 'Canon', model: 'EOS R6', shutter: 1 / 125, aperture: 2.8, focalLength: 50, iso: 400 }
const expected = { camera, lens: 'RF50mm F1.8 STM', taken: '2025-05-03 14:25:36' }
const project = (photos: unknown[]) => ({ active: 'test', projects: [{ id: 'test', photos }] })
const thumb = 'data:image/png;base64,AA=='

type Decoder = (file: string, notify: (value: object) => void) => Promise<Buffer>
async function setup(t: TestContext, decodeRaw: Decoder = () => assert.fail('不得解码原片')) {
  const root = await fs.realpath(tmpdir())
  const folder = await fs.realpath(await fs.mkdtemp(join(root, 'stride-info-')))
  const lib = openLibrary(':memory:', { rawExtensions: ['nef'], decodeRaw })
  async function add(name: string, data: Buffer) {
    const file = join(folder, name)
    await fs.writeFile(file, data)
    const [source] = await lib.scan([file])
    return { file, source: { ...source, thumb } }
  }
  t.after(async () => {
    lib.close()
    assert.equal(dirname(folder), root)
    assert.match(basename(folder), /^stride-info-[a-z0-9]+$/i)
    assert.equal(await fs.realpath(folder), folder)
    await fs.rm(folder, { recursive: true, force: true })
  })
  return { folder, lib, add }
}

test('JPEG 大小端与短文本、长 ISO、闰日，显示拍摄时间且不采用修改时间', async (t) => {
  const { add, lib } = await setup(t)
  for (const little of [true, false]) {
    const data = jpegWithExif({ little })
    const { source } = await add(little ? 'one.JPG' : 'two.jpeg', data)
    assert.deepEqual(await lib.photoInfo(source.id), { ...expected, bytes: data.length })
  }
  const data = jpegWithExif({ make: 'ABC', little: false, iso: 102400, taken: '2024:02:29 00:00:01' })
  const { source } = await add('three.JpEg', data)
  assert.deepEqual(await lib.photoInfo(source.id), {
    ...expected,
    bytes: data.length,
    camera: { ...camera, make: 'ABC', iso: 102400 },
    taken: '2024-02-29 00:00:01',
  })
})

test('定点只读 JPEG 白名单字段，不读取定位、序列号、作者或图像数据，项目保存不写入 EXIF', async (t) => {
  const { add, lib } = await setup(t)
  const data = jpegWithExif()
  const { source, file } = await add('photo.jpg', data)
  lib.save(project([source]))
  const before = lib.loadTransfer()
  const reads: { start: number; end: number }[] = []
  const open = fs.open
  const modes: string[] = []
  t.mock.method(fs, 'open', async (filename: string, mode: string) => {
    const handle = await open(filename, mode)
    if (filename === file) {
      modes.push(mode)
      const read = handle.read.bind(handle)
      t.mock.method(handle, 'read', (buffer: Buffer, offset: number, count: number, pos: number) => {
        reads.push({ start: pos, end: pos + count })
        return read(buffer, offset, count, pos)
      })
    }
    return handle
  })
  const info = await lib.photoInfo(source.id)
  assert.deepEqual(info, { ...expected, bytes: data.length })
  assert.deepEqual(modes, ['r'])
  assert.ok(reads.length > 0 && reads.every((r) => r.end - r.start <= 128))
  assert.ok(reads.reduce((n, r) => n + r.end - r.start, 0) < data.length)
  for (const token of ['PRIVATE-AUTHOR', 'PRIVATE-GPS', 'PRIVATE-BODY-SERIAL', 'PRIVATE-LENS-SERIAL']) {
    const start = data.indexOf(token)
    assert.ok(start > 0)
    assert.ok(reads.every((r) => r.end <= start || r.start >= start + token.length))
  }
  assert.ok(reads.every((r) => r.end <= data.indexOf(Buffer.from([0xff, 0xda]))))
  assert.deepEqual(lib.loadTransfer(), before)
  lib.save(project([source]))
  assert.doesNotMatch(JSON.stringify(lib.loadTransfer()), /Canon|RF50mm|2025-05|PRIVATE|shutter/)
  assert.deepEqual(await fs.readFile(file), data)
})

test('JPEG 跳过 XMP 和填充，遇到图像扫描、超出头部上限或格式错误时只给大小', async (t) => {
  const { add, lib } = await setup(t)
  const jpeg = jpegWithExif()
  const insert = (block: Buffer) => Buffer.concat([jpeg.subarray(0, 2), block, jpeg.subarray(2)])
  const xmp = insert(Buffer.from([0xff, 0xff, 0xe1, 0, 8, 65, 66, 67, 68, 69, 70]))
  const { source } = await add('xmp.JPG', xmp)
  assert.deepEqual(await lib.photoInfo(source.id), { ...expected, bytes: xmp.length })
  const app2 = Buffer.concat([Buffer.from([0xff, 0xe2, 0xff, 0xff]), Buffer.alloc(65533)])
  const inputs = [
    Buffer.concat([jpeg.subarray(0, 2), jpeg.subarray(jpeg.indexOf(Buffer.from([0xff, 0xdb])))]),
    insert(Buffer.concat(Array(4).fill(app2))),
    insert(Buffer.from([0xff, 0xda, 0, 2])),
    insert(Buffer.from([0xff, 0xe1, 0, 1])),
    insert(Buffer.alloc(99, 0xff)),
    jpeg.subarray(0, 121),
    Buffer.from('this is not a JPEG'),
    Buffer.alloc(0),
  ]
  for (const [i, bytes] of inputs.entries()) {
    const { source } = await add(i + '.jpg', bytes)
    assert.deepEqual(await lib.photoInfo(source.id), { bytes: bytes.length })
  }
  const other = await add('no-jpeg.png', jpeg)
  assert.deepEqual(await lib.photoInfo(other.source.id), { bytes: jpeg.length })
})

test('无效时间、异常数值和损坏的 TIFF 目录或越界引用不产生虚假数据', async (t) => {
  const { add, lib } = await setup(t)
  const data = jpegWithExif({
    shutter: [1, 0],
    aperture: [9999, 1],
    focalLength: [0, 1],
    iso: 0,
    taken: '2025:02:29 24:00:12',
    make: 'unknown',
    model: ' EOS\u0000ignored',
    lens: 'x'.repeat(160),
  })
  const { source } = await add('bad-fields.jpg', data)
  assert.deepEqual(await lib.photoInfo(source.id), { bytes: data.length, camera: { model: 'EOS' } })
  const jpeg = jpegWithExif()
  const base = jpeg.indexOf('Exif\0\0') + 6
  const initial = base + jpeg.readUInt32LE(base + 4)
  const modified = async (offset: number, value: number) => {
    const copy = Buffer.from(jpeg)
    copy.writeUInt32LE(value, offset)
    const { source } = await add(offset + '.jpg', copy)
    return lib.photoInfo(source.id)
  }
  const bytes = jpeg.length
  assert.deepEqual(await modified(base, 0), { bytes })
  assert.deepEqual(await modified(base + 4, 0xfffffff0), { bytes })
  assert.deepEqual(await modified(initial, 0xffff), { bytes })
  // The fixture's fifth IFD0 entry points to the capture directory.
  const pointer = initial + 2 + 4 * 12 + 8
  const main = { bytes, camera: { make: 'Canon', model: 'EOS R6' } }
  assert.deepEqual(await modified(pointer, initial - base), main)
  assert.deepEqual(await modified(pointer, 0xffffffff), main)
  const sub = base + jpeg.readUInt32LE(pointer)
  const badExposure = await modified(sub + 2 + 8, jpeg.length - base - 16)
  assert.equal(badExposure.camera.shutter, undefined)
  assert.equal(badExposure.camera.aperture, 2.8)
})

test('仅授权 ID 生效，示例、虚拟副本移出、原片丢失及重新定位不泄露旧位置', async (t) => {
  const { add, lib, folder } = await setup(t)
  const data = jpegWithExif()
  const { source, file } = await add('photo.jpg', data)
  const sample = { id: 'summer-1', thumb }
  lib.save(project([source, sample]))
  for (const id of [sample.id, file, {}, ['id'], 0, null, 'a'.repeat(36)])
    assert.deepEqual(await lib.photoInfo(id), {})
  const copy = { ...source, id: lib.copy(source.id) }
  assert.deepEqual(await lib.photoInfo(copy.id), { ...expected, bytes: data.length })
  lib.save(project([source, copy]))
  lib.save(project([source]))
  assert.deepEqual(await lib.photoInfo(copy.id), {})
  assert.throws(() => lib.save(project([source, copy])), /已授权/)
  copy.id = lib.copy(source.id)
  lib.save(project([source, copy]))
  assert.deepEqual(await lib.photoInfo(copy.id), { ...expected, bytes: data.length })
  const moved = join(folder, 'other')
  await fs.mkdir(moved)
  const newFile = join(moved, source.name)
  await fs.rename(file, newFile)
  assert.deepEqual(await lib.photoInfo(source.id), {})
  assert.equal((await lib.relocate(source.id, chooseOriginal(newFile))).status, 'ok')
  assert.deepEqual(await lib.photoInfo(source.id), { ...expected, bytes: data.length })
  assert.deepEqual(await lib.photoInfo(copy.id), {})
})

test('RAW 和虚拟副本仅使用当前文件已解码的白名单参数，不读取额外属性或重复解码', async (t) => {
  let calls = 0
  let privateReads = 0
  const { add, lib } = await setup(
    t,
    async (_path: string, notify: (value: object) => void) => {
      calls++
      notify({
        ...camera,
        get gps() {
          privateReads++
          return 'private'
        },
        get serial() {
          privateReads++
          return 'private'
        },
      })
      return Buffer.alloc(1)
    },
  )
  const { source, file } = await add('example.NEF', Buffer.from('synthetic'))
  const copy = lib.copy(source.id)
  assert.deepEqual(await lib.photoInfo(source.id), { bytes: 9 })
  assert.equal(calls, 0)
  await lib.read(source.id)
  const info = await lib.photoInfo(copy)
  assert.deepEqual(info, { bytes: 9, camera })
  info.camera.model = 'modified'
  assert.equal((await lib.photoInfo(source.id)).camera.model, 'EOS R6')
  await fs.writeFile(file, 'replaced')
  assert.deepEqual(await lib.photoInfo(source.id), { bytes: 8 })
  assert.equal(calls, 1)
  assert.equal(privateReads, 0)
})

test('读取途中重新定位同名照片，不把旧文件的拍摄信息传给新照片', async (t) => {
  const { add, folder, lib } = await setup(t)
  const { source, file } = await add('same.jpg', jpegWithExif())
  lib.save(project([source]))
  const moved = join(folder, 'new', source.name)
  await fs.mkdir(dirname(moved))
  await fs.writeFile(moved, jpegWithExif({ model: 'EOS R8' }))
  const lstat = fs.lstat
  let checks = 0
  t.mock.method(fs, 'lstat', async (name: string, options: unknown) => {
    const info = await lstat(name, options)
    if (name === file && ++checks === 2) {
      // Move after inspection but before returning the old file's metadata.
      await fs.rename(file, join(folder, 'archived.jpg'))
      await lib.relocate(source.id, chooseOriginal(moved))
    }
    return info
  })
  assert.deepEqual(await lib.photoInfo(source.id), {})
  assert.equal((await lib.photoInfo(source.id)).camera.model, 'EOS R8')
})

test('超大文件不打开，读取途中失败也关闭句柄', async (t) => {
  const { add, lib } = await setup(t)
  const data = jpegWithExif()
  const { source, file } = await add('too-large.jpg', data)
  const stat = await fs.lstat(file)
  const large = t.mock.method(fs, 'lstat', async () => ({
    ...stat,
    size: 512 * 1024 * 1024 + 1,
    isFile: () => true,
  }))
  const open = fs.open
  let closed = 0
  const start = t.mock.method(fs, 'open', async (name: string, mode: string) => {
    const handle = await open(name, mode)
    const close = handle.close.bind(handle)
    t.mock.method(handle, 'read', async () => {
      throw Error('test')
    })
    t.mock.method(handle, 'close', async () => {
      closed++
      return close()
    })
    return handle
  })
  assert.deepEqual(await lib.photoInfo(source.id), {})
  assert.equal(start.mock.callCount(), 0)
  large.mock.restore()
  assert.deepEqual(await lib.photoInfo(source.id), { bytes: data.length })
  assert.equal(closed, 1)
})
