import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { PNG } from 'pngjs'
import { openLibrary } from '../../desktop/library.cjs'
import { isThumbnailURL, thumbnailBase } from '../../desktop/thumbnail-url.mjs'
import { blank, type Library, type Photo } from '../../src/core/model.ts'
import { createAssetSession } from '../../src/platform/assets.ts'
import { jpegWithExif } from '../fixtures/photo-exif.mjs'

const open = (file = ':memory:') =>
  openLibrary(file, { rawExtensions: ['nef'], decodeRaw: () => assert.fail('缩略图不读取或解码原片') })
const dataURL = (data: Buffer, type = 'png') => 'data:image/' + type + ';base64,' + data.toString('base64')
function fixture(width = 64, height = 64) {
  const image = new PNG({ width, height })
  let seed = 21
  for (let i = 0; i < image.data.length; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    image.data[i] = seed >>> 24
  }
  return PNG.sync.write(image)
}
const pixels = fixture()
const photo = (id: string, thumb = dataURL(pixels)): Photo => ({
  id, thumb, name: 'test.png', width: 64, height: 64, edit: blank(), exported: false,
})
const catalog = (photos: Photo[]): Library => ({
  active: 'work',
  projects: [{ id: 'work', name: '项目', current: photos[0]?.id ?? '', photos }],
  presets: [],
})

test('千张图库的工作区清单只传不含路径的临时引用，完整快照仍可单独读取', (t) => {
  const lib = open()
  t.after(() => lib.close())
  const thumb = dataURL(pixels)
  lib.save(catalog(Array.from({ length: 1000 }, (_, i) => photo('summer-' + i, thumb))))
  const full = Buffer.byteLength(JSON.stringify(lib.loadTransfer()))
  const packet = lib.loadTransfer('workspace')
  const rows: Photo[] = packet.projects[0].photos
  const json = JSON.stringify(packet)
  const compact = Buffer.byteLength(json)
  t.diagnostic('1000 张，完整清单 ' + full + ' 字节，工作区清单 ' + compact + ' 字节')
  assert.ok(compact * 20 < full)
  assert.doesNotMatch(json, /base64|data:image|file:\/\//)
  assert.equal(new Set(rows.map((p) => p.thumb)).size, 1000)
  assert.ok(rows.every((p) => isThumbnailURL(p.thumb) && !p.thumb.includes(p.id)))
  const url = rows[0].thumb
  const first = lib.thumbnail(url)
  assert.deepEqual(first, { data: pixels, type: 'image/png' })
  assert.equal(lib.thumbnail(url), first)
  for (const p of rows.slice(1, 65)) lib.thumbnail(p.thumb)
  assert.notEqual(lib.thumbnail(url), first)
  assert.equal(lib.loadTransfer('workspace').projects[0].photos[0].thumb, url)
})

test('虚拟副本从授权行取得缩略图，回滚和移出原片均不会写入临时地址', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'stride-thumb-'))
  const dbFile = join(dir, 'library.sqlite3')
  const source = join(dir, 'fixture.png')
  await writeFile(source, pixels)
  let lib = open(dbFile)
  const sql = new DatabaseSync(dbFile)
  t.after(async () => {
    lib.close()
    sql.close()
    await rm(dir, { recursive: true, force: true })
  })
  const [entry] = await lib.scan([source])
  await lib.read(entry.id)
  lib.save(catalog([photo(entry.id), photo('summer-2')]))
  const session = createAssetSession()
  const { projects } = session.restore(lib.loadTransfer('workspace'))
  const [original, other] = projects[0].photos
  const copy = { ...original, id: lib.copy(original.id), copyOf: original.id }
  const clone = { ...copy, id: lib.copy(copy.id) }
  const save = (photos: Photo[]) => session.save(catalog(photos), (packet) => lib.saveTransfer(packet))
  await assert.rejects(save([original, other, { ...copy, thumb: other.thumb }]), /缩略图引用/)
  assert.throws(() => lib.save(catalog([photo('summer-4', original.thumb)])), /缩略图无效/)
  assert.throws(() => lib.save(catalog([photo('unregistered', original.thumb)])), /已授权/)
  sql.exec("CREATE TRIGGER fail BEFORE UPDATE ON catalog BEGIN SELECT RAISE(ROLLBACK,'full'); END")
  await assert.rejects(save([original, copy, clone]), /full/)
  assert.deepEqual(lib.thumbnail(other.thumb).data, pixels)
  sql.exec('DROP TRIGGER fail')
  await save([original, copy, clone])
  assert.equal(lib.thumbnail(other.thumb), undefined)
  await save([original, clone])
  await assert.rejects(save([original, copy, clone]), /已授权/)
  await save([clone])
  assert.throws(() => lib.original(entry.id))
  assert.equal(lib.original(clone.id), source)
  assert.deepEqual(lib.thumbnail(original.thumb).data, pixels)
  assert.equal(lib.load().projects[0].photos[0].thumb, dataURL(pixels))
  const manifest = sql.prepare('SELECT content FROM catalog').get()!.content as string
  assert.doesNotMatch(manifest, /stride:\/\/|base64|fixture\.png/)
  lib.close()
  assert.equal(lib.thumbnail(original.thumb), undefined)
  lib = open(dbFile)
  const reopened = lib.loadTransfer('workspace').projects[0].photos[0]
  assert.notEqual(reopened.thumb, original.thumb)
  assert.equal(lib.thumbnail(original.thumb), undefined)
  assert.deepEqual(lib.thumbnail(reopened.thumb).data, pixels)
  lib.save(catalog([]))
  assert.equal(lib.thumbnail(reopened.thumb), undefined)
})

test('只接受会话内的完整地址和尺寸受限的 PNG、JPEG，拒绝损坏和越界的缩略图', (t) => {
  const lib = open()
  t.after(() => lib.close())
  const jpeg = jpegWithExif()
  const tooWide = Buffer.from(jpeg)
  tooWide.writeUInt16BE(341, tooWide.indexOf(Buffer.from([0xff, 0xc0])) + 7)
  const inputs = [
    dataURL(jpeg, 'jpeg'), dataURL(pixels, 'jpeg'), dataURL(jpeg), dataURL(fixture(341, 1)),
    dataURL(tooWide, 'jpeg'), dataURL(Buffer.from('broken')),
  ]
  lib.save(catalog(inputs.map((thumb, i) => photo('summer-' + i, thumb))))
  const [first, ...invalid] = lib.loadTransfer('workspace').projects[0].photos
  const { thumb } = first
  assert.deepEqual(lib.thumbnail(thumb), { type: 'image/jpeg', data: jpeg })
  for (const item of invalid) assert.equal(lib.thumbnail(item.thumb), undefined)
  for (const input of [
    null, {}, 'file:///x.jpg', thumbnailBase + first.id, thumbnailBase + crypto.randomUUID(),
    thumb + '?download', thumb + '#x', thumb + '/1', thumb + '%2f', thumb.replace('editor', 'other'),
  ]) assert.equal(lib.thumbnail(input), undefined)
  for (const input of [thumb, 'data:image/svg+xml;base64,YQ==', 'data:image/png;base64,' + 'A'.repeat(1024 * 1024)])
    assert.throws(() => lib.save(catalog([photo('summer-100', input)])), /缩略图无效/)
  assert.throws(() => lib.loadTransfer('../photo'), /读取方式/)
})
