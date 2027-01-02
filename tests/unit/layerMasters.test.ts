import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Readable } from 'node:stream'
import { test, type TestContext } from 'node:test'
import { createDeflate, crc32, deflateSync } from 'node:zlib'
import { PNG } from 'pngjs'
import { openLibrary } from '../../desktop/library.cjs'
import { createAssetSession } from '../../src/platform/assets.ts'
import type { AssetTransfer } from '../../desktop/asset-fields.mjs'

type Master = { id: string; width: number; height: number }
type Handle = ReturnType<typeof openLibrary>
const thumb = 'data:image/png;base64,AA=='
const preview = 'data:image/png;base64,AQID'
const makePng = (channel = 73) =>
  PNG.sync.write({
    width: 3,
    height: 1,
    data: Buffer.from([channel, 0, 55, 255, 12, 34, 56, 127, 78, 90, 123, 0]),
  })
const image = makePng()
const layer = (master?: Master) => ({ kind: 'image', src: preview, ...(master && { master }) })
const photo = (master?: Master, id = 'summer-0') => ({ id, thumb, edit: { layers: [layer(master)] } })
const catalog = (photos: unknown[], trash: unknown[] = []) => ({
  active: 'work',
  projects: [
    { id: 'work', photos },
    { id: 'trash', trashed: true, photos: trash },
  ],
})

async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'ImageStride-masters-'))
  const path = join(dir, 'test.sqlite3')
  const db = new DatabaseSync(path)
  const live = new Set<Handle>()
  const open = () => {
    const library = openLibrary(path, { rawExtensions: [] })
    live.add(library)
    return library
  }
  const close = (lib: Handle) => {
    if (live.delete(lib)) return lib.close()
  }
  t.after(async () => {
    for (const lib of live) await close(lib)
    db.close()
    await rm(dir, { recursive: true, force: true })
  })
  const count = () => db.prepare('SELECT count(*) AS n FROM layer_masters_v1').get()!.n
  return { db, open, close, count }
}

test('独立的内存图库也可保存 RGB PNG，同一摘要不会授权另一个图库', async (t) => {
  const local = openLibrary(':memory:', { rawExtensions: [] })
  const other = openLibrary(':memory:', { rawExtensions: [] })
  t.after(() => {
    local.close()
    other.close()
  })
  const rgb = PNG.sync.write({ width: 1, height: 1, data: Buffer.from([36, 42, 57, 255]) }, { colorType: 2 })
  assert.equal(rgb[25], 2)
  const ref = await local.storeLayerMaster(rgb)
  const data = catalog([photo(ref)])
  await local.saveTransfer(data)
  assert.deepEqual(Buffer.from(await local.loadLayerMaster(ref.id)), rgb)
  await assert.rejects(other.loadLayerMaster(ref.id), /缺少/)
  await assert.rejects(other.saveTransfer(data), /缺少/)
  assert.equal(other.loadTransfer(), undefined)
})

test('母版只存一次原始 PNG，图库和增量保存只传预览与引用，透明像素不变', async (t) => {
  const { open, close, count, db } = await fixture(t)
  const lib = open()
  const padded = Buffer.concat([Buffer.from('unused'), image, Buffer.from('end')])
  const view = new Uint8Array(padded.buffer, padded.byteOffset + 6, image.length)
  const writes = [lib.storeLayerMaster(view), lib.storeLayerMaster(view)]
  view.fill(0)
  const [ref, duplicate] = await Promise.all(writes)
  assert.deepEqual(ref, { id: createHash('sha256').update(image).digest('hex'), width: 3, height: 1 })
  assert.deepEqual(duplicate, ref)
  assert.equal(count(), 1)
  const original = await lib.loadLayerMaster(ref.id)
  assert.ok(original instanceof Uint8Array)
  assert.deepEqual(Buffer.from(original), image)
  assert.deepEqual(PNG.sync.read(Buffer.from(original)).data, PNG.sync.read(image).data)
  original.fill(0)
  assert.deepEqual(Buffer.from(await lib.loadLayerMaster(ref.id)), image)
  const session = createAssetSession()
  const libData = catalog([photo(ref)]) as unknown as AssetTransfer
  for (let i = 0; i < 3; i++) {
    await session.save(libData, async (packet) => {
      assert.deepEqual(
        packet.editAssetsV1?.map(([, s]) => s),
        i === 0 ? [preview] : [],
      )
      lib.save(packet)
    })
    const packet = lib.loadTransfer()
    assert.equal(packet.editAssetsV1.length, 1)
    assert.equal(packet.editAssetsV1[0][1], preview)
    assert.deepEqual(packet.projects[0].photos[0].edit.layers[0].master, ref)
    assert.ok(!JSON.stringify(packet).includes(image.toString('base64')))
  }
  assert.deepEqual(lib.load(), libData)
  const raw = db.prepare('SELECT typeof(png) AS storage,length(png) AS bytes FROM layer_masters_v1').get()!
  assert.equal(raw.storage, 'blob')
  assert.equal(raw.bytes, image.length)
  close(lib)
  const reopened = open()
  assert.deepEqual(reopened.load(), libData)
  assert.deepEqual(Buffer.from(await reopened.loadLayerMaster(ref.id)), image)
})

test('撤销、重做、虚拟副本、跨项目与回收站共用母版，只有结束会话才回收', async (t) => {
  const { open, close, count } = await fixture(t)
  const lib = open()
  const ref = await lib.storeLayerMaster(image)
  const first = photo(ref)
  lib.save(catalog([first]))
  const copy = photo(ref, lib.copy(first.id))
  const pair = catalog([first], [copy])
  lib.save(pair)
  lib.save(catalog([photo()], [photo(undefined, copy.id)]))
  assert.equal(count(), 1, '撤销时重做仍需要原分辨率数据')
  const secondary = open()
  assert.deepEqual(Buffer.from(await secondary.loadLayerMaster(ref.id)), image)
  close(secondary)
  assert.equal(count(), 1, '关闭第二个句柄不能清掉首个句柄的撤销历史')
  lib.save(pair)
  assert.deepEqual(lib.load(), pair)
  lib.save(catalog([], [copy]))
  close(lib)
  assert.equal(count(), 1, '仅回收站引用也要保留')
  const later = open()
  assert.deepEqual(Buffer.from(await later.loadLayerMaster(ref.id)), image)
  later.save(catalog([]))
  later.save(catalog([]))
  assert.equal(count(), 1)
  close(later)
  assert.equal(count(), 0)
  await assert.rejects(open().loadLayerMaster(ref.id), /缺少/)
})

test('自定义背景与图片图层共用母版，隐藏、停用或仅由背景引用时保留', async (t) => {
  const { open, close, count } = await fixture(t)
  const first = open()
  const a = await first.storeLayerMaster(image)
  const b = await first.storeLayerMaster(makePng(44))
  const still = (master: Master) => ({
    id: 'summer-1',
    thumb,
    edit: {
      background: {
        mode: 'solid',
        matte: { payload: 'mask' },
        image: { w: 1, h: 1, payload: 'preview-bg', master },
      },
    },
  })
  const hidden = { ...photo(), edit: { layers: [{ ...layer(b), visible: false, opacity: 0 }] } }
  await first.saveTransfer(catalog([photo(a), still(a)]))
  await first.saveTransfer(catalog([hidden], [still(a)]))
  await close(first)
  assert.equal(count(), 2)
  const second = open()
  assert.deepEqual(second.load(), catalog([hidden], [still(a)]))
  const packet = second.loadTransfer()
  const payloads = packet.editAssetsV1.map(([, value]: [string, string]) => value)
  assert.deepEqual(payloads.sort(), [preview, 'mask', 'preview-bg'].sort())
  assert.deepEqual(Buffer.from(await second.loadLayerMaster(a.id)), image)
  assert.deepEqual(Buffer.from(await second.loadLayerMaster(b.id)), makePng(44))
  await assert.rejects(second.saveTransfer(catalog([still({ ...a, width: 99 })])), /尺寸不符/)
  await assert.rejects(second.saveTransfer(catalog([still({ ...a, id: '../background.png' })])), /引用无效/)
  await second.saveTransfer(catalog([still(a)]))
  await close(second)
  assert.equal(count(), 1)
  const third = open()
  assert.deepEqual(Buffer.from(await third.loadLayerMaster(a.id)), image)
  await assert.rejects(third.loadLayerMaster(b.id), /缺少/)
})

test('桌面存取排队，失败不影响后续保存，关闭等待已提交的工作', async (t) => {
  const { open, close, count } = await fixture(t)
  const lib = open()
  const receipt = { id: createHash('sha256').update(image).digest('hex'), width: 3, height: 1 }
  const copy = new Uint8Array(image)
  const failed = assert.rejects(lib.storeLayerMaster(new Uint8Array(64), true), /PNG/)
  const store = lib.storeLayerMaster(copy, true)
  const save = lib.saveTransfer(catalog([photo(receipt)]))
  const read = lib.loadLayerMaster(receipt.id)
  const closing = close(lib)
  await assert.rejects(lib.saveTransfer(catalog([])), /已经关闭/)
  await failed
  assert.deepEqual(await store, receipt)
  assert.equal(copy.byteLength, 0, '主进程独有的 IPC 副本应直接移交给工作线程')
  await save
  assert.deepEqual(Buffer.from(await read), image)
  await closing
  assert.equal(count(), 1)
  const next = open()
  assert.deepEqual(next.load(), catalog([photo(receipt)]))
})

test('母版写入与图库提交失败可重试，清理只依据最后一次成功保存的清单', async (t) => {
  const { open, close, db, count } = await fixture(t)
  const lib = open()
  const a = await lib.storeLayerMaster(image)
  lib.save(catalog([photo(a)]))
  db.exec("CREATE TRIGGER full BEFORE INSERT ON layer_masters_v1 BEGIN SELECT RAISE(ABORT,'disk full'); END;")
  await assert.rejects(lib.storeLayerMaster(makePng(74)), /disk full/)
  assert.equal(count(), 1)
  db.exec('DROP TRIGGER full')
  const b = await lib.storeLayerMaster(makePng(74))
  db.exec("CREATE TRIGGER fail BEFORE UPDATE ON catalog BEGIN SELECT RAISE(ROLLBACK,'catalog failed'); END;")
  assert.throws(() => lib.save(catalog([photo(b)])), /catalog failed/)
  assert.deepEqual(lib.load(), catalog([photo(a)]))
  assert.deepEqual(Buffer.from(await lib.loadLayerMaster(b.id)), makePng(74))
  db.exec('DROP TRIGGER fail')
  lib.save(catalog([photo(b)]))
  assert.equal(count(), 2)
  db.exec("CREATE TRIGGER fail BEFORE UPDATE ON catalog BEGIN SELECT RAISE(ABORT,'rejected'); END;")
  assert.throws(() => lib.save(catalog([photo(a)])), /rejected/)
  close(lib)
  assert.equal(count(), 1)
  const later = open()
  assert.deepEqual(later.load(), catalog([photo(b)]))
  await assert.rejects(later.loadLayerMaster(a.id), /缺少/)
  assert.deepEqual(Buffer.from(await later.loadLayerMaster(b.id)), makePng(74))
})

test('异常退出留下的母版在重启时回收，清理失败、损坏清单均保守跳过', async (t) => {
  const { open, close, db, count } = await fixture(t)
  const lib = open()
  const a = await lib.storeLayerMaster(image)
  await lib.storeLayerMaster(makePng(76))
  lib.save(catalog([photo(a)]))
  db.exec("CREATE TRIGGER busy BEFORE DELETE ON layer_masters_v1 BEGIN SELECT RAISE(ABORT,'busy'); END;")
  close(lib)
  assert.equal(count(), 2)
  db.exec('DROP TRIGGER busy')
  const saved = db.prepare('SELECT content FROM catalog WHERE id=1').get()!.content
  db.exec("UPDATE catalog SET content='{' WHERE id=1")
  const damaged = open()
  assert.equal(count(), 2)
  close(damaged)
  assert.equal(count(), 2)
  db.prepare('UPDATE catalog SET content=? WHERE id=1').run(saved)
  const recovered = open()
  assert.equal(count(), 1)
  assert.deepEqual(Buffer.from(await recovered.loadLayerMaster(a.id)), image)
})

test('旧版仅有 src 的图层仍可读。拒绝路径、伪造引用、错误尺寸和损坏字节', async (t) => {
  const { open, db } = await fixture(t)
  db.exec(`
    CREATE TABLE catalog (id INTEGER PRIMARY KEY CHECK(id=1), content TEXT NOT NULL);
    CREATE TABLE photos (id TEXT PRIMARY KEY, original TEXT, thumbnail TEXT NOT NULL);
  `)
  const legacy = photo()
  db.prepare('INSERT INTO catalog VALUES(1,?)').run(
    JSON.stringify(catalog([{ id: legacy.id, edit: legacy.edit }])),
  )
  db.prepare('INSERT INTO photos VALUES(?,NULL,?)').run(legacy.id, thumb)
  const lib = open()
  assert.deepEqual(lib.load(), catalog([legacy]))
  lib.save(lib.load())
  const ref = await lib.storeLayerMaster(image)
  const good = catalog([photo(ref)])
  lib.save(good)
  for (const id of [
    '../a.png',
    'C:\\photo.png',
    'file:///tmp/picture',
    ref.id.toUpperCase(),
    ref.id + '\n',
    'a'.repeat(65),
    7,
    null,
    {},
  ]) {
    await assert.rejects(lib.loadLayerMaster(id), /无效/)
    assert.throws(() => lib.save(catalog([photo({ ...ref, id: id as string })])), /无效/)
  }
  for (const invalid of [
    { ...ref, width: 4 },
    { ...ref, height: 0 },
    { ...ref, id: '0'.repeat(64) },
    { ...ref, path: 'd:/local.png' },
  ]) {
    assert.throws(() => lib.save(catalog([photo(invalid)])), /引用无效|尺寸不符/)
  }
  assert.throws(
    () => lib.save(catalog([{ ...legacy, edit: { layers: [{ kind: 'text', master: ref }] } }])),
    /引用无效/,
  )
  assert.deepEqual(lib.load(), good)
  db.prepare('UPDATE layer_masters_v1 SET png=? WHERE id=?').run(makePng(98), ref.id)
  await assert.rejects(lib.loadLayerMaster(ref.id), /校验失败/)
  assert.deepEqual(await lib.storeLayerMaster(image), ref)
  assert.deepEqual(Buffer.from(await lib.loadLayerMaster(ref.id)), image)
})

function chunk(name: string, bytes: Buffer) {
  const out = Buffer.alloc(bytes.length + 12)
  out.writeUInt32BE(bytes.length, 0)
  out.write(name, 4, 4, 'ascii')
  bytes.copy(out, 8)
  out.writeUInt32BE(crc32(out.subarray(4, -4)), out.length - 4)
  return out
}
function synthetic(width: number, height: number, compressed: Buffer) {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header[8] = 8
  header[9] = 6
  const mid = Math.floor(compressed.length / 2)
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', header),
    chunk('IDAT', compressed.subarray(0, mid)),
    chunk('IDAT', compressed.subarray(mid)),
    chunk('IEND', Buffer.alloc(0)),
  ])
}
test('PNG 输入验证尺寸、长边、块校验、解压长度和行过滤器，拒绝附加数据', async (t) => {
  const { open, count } = await fixture(t)
  const lib = open()
  const valid = deflateSync(Buffer.alloc(5))
  const damaged = Buffer.from(image)
  damaged[damaged.length - 1] ^= 1
  for (const bad of [
    'a.png',
    image.buffer,
    Array.from(image),
    new Uint16Array(40),
    image.subarray(0, -1),
    damaged,
    Buffer.concat([image, Buffer.from('more')]),
    ...['IHDR', 'acTL', 'ABCD'].map((tag) =>
      Buffer.concat([image.subarray(0, 33), chunk(tag, Buffer.alloc(8)), image.subarray(33)]),
    ),
    synthetic(0, 1, valid),
    synthetic(16385, 1, valid),
    synthetic(1, 16385, valid),
    synthetic(8000, 8001, valid),
    synthetic(1, 1, Buffer.from('no pixels')),
    synthetic(1, 1, deflateSync(Buffer.alloc(4))),
    synthetic(1, 1, deflateSync(Buffer.alloc(6))),
    synthetic(1, 1, deflateSync(Buffer.from([5, 1, 2, 3, 4]))),
    synthetic(1, 1, Buffer.concat([valid, Buffer.from('more')])),
  ])
    await assert.rejects(lib.storeLayerMaster(bad), /PNG|像素/)
  assert.equal(count(), 0)
  const edge = await lib.storeLayerMaster(synthetic(16384, 1, deflateSync(Buffer.alloc(16384 * 4 + 1))))
  assert.equal(edge.width, 16384)
})

// Produce a real high-resolution RGBA PNG without materializing hundreds of MB
// of test pixels or reading any photographer's image files.
async function largeImage(width: number, height: number) {
  const block = Buffer.alloc((width * 4 + 1) * 32)
  function* rows() {
    for (let n = 0; n < height; n += 32) yield block.subarray(0, Math.min(32, height - n) * (width * 4 + 1))
  }
  const pieces = []
  for await (const part of Readable.from(rows(), { objectMode: false }).pipe(createDeflate({ level: 1 })))
    pieces.push(part)
  return synthetic(width, height, Buffer.concat(pieces))
}

test('2400 万、约 4500 万和上限 6400 万像素图层按原尺寸逐字节重开', async (t) => {
  const { open, close } = await fixture(t)
  const lib = open()
  const files = []
  for (const [width, height] of [
    [6000, 4000],
    [8256, 5504],
    [8000, 8000],
  ]) {
    const png = await largeImage(width, height)
    const ref = await lib.storeLayerMaster(png)
    assert.equal(ref.width, width)
    assert.equal(ref.height, height)
    files.push({ ref, png })
  }
  lib.save(catalog(files.map(({ ref }, i) => photo(ref, 'summer-' + i))))
  close(lib)
  const reopened = open()
  for (const { ref, png } of files) assert.deepEqual(Buffer.from(await reopened.loadLayerMaster(ref.id)), png)
})
