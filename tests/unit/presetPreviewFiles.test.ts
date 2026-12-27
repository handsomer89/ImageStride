import assert from 'node:assert/strict'
import { test } from 'node:test'
import { openLibrary } from '../../desktop/library.cjs'
import { createAssetSession } from '../../src/platform/assets.ts'
import { scaledPreset, type Preset } from '../../src/core/model.ts'
import { parsePresetFile, serializePreset } from '../../src/core/presetFiles.ts'
import { makePreview, previewByteLimit, validPreview } from '../../src/core/presets/preview.ts'
import { parsePack, readFiles, serializePack } from '../../src/core/presets/exchange.ts'
import { addEntries, editEntry, emptyShelf, kindOf, partOf, readShelf, stack } from '../../src/core/presets/library.ts'
import { presetIncludes, selectPresetParts } from '../../src/core/presets/capture.ts'
import { xmpExport } from '../../src/core/presets/xmpExport.ts'

// One grayscale block with a single DC coefficient and an end-of-block code.
const prefix = 'data:image/jpeg;base64,'
const url = (bytes: number[]) => prefix + Buffer.from(bytes).toString('base64')
function jpeg(dc = 0x1f, width = 1, height = 1, extra: number[] = []) {
  return [
    0xff, 0xd8, ...extra,
    0xff, 0xdb, 0, 67, 0, 80, ...Array(63).fill(1),
    0xff, 0xc0, 0, 11, 8, height >> 8, height & 255, width >> 8, width & 255, 1, 1, 0x11, 0,
    0xff, 0xc4, 0, 38, 0, 1, ...Array(15).fill(0), 1, 0x10, 1, ...Array(15).fill(0), 0,
    0xff, 0xda, 0, 8, 1, 1, 0, 0, 63, 0, dc,
    0xff, 0xd9,
  ]
}
const preview = { before: url(jpeg()), after: url(jpeg(0x5f)) }
const base: Preset = { name: '柔光', values: { exposure: 0.3 } }
const local = { ...base, preview, hubCode: 'local-only' }
const native = (preset: unknown) =>
  parsePresetFile('a.islook', JSON.stringify({ format: 'ImageStride', version: 2, preset })).preset

// One solid 1 × 1 canvas encoded with libwebp. The stored frame is the
// original browser VP8 payload, with its ICC container removed.
const webpPrefix = 'data:image/webp;base64,'
const still = Buffer.from(
  'UklGRjwAAABXRUJQVlA4IDAAAAAQAgCdASoBAAEAAUAmJaACdLoB+AH4AAPIAP7s4y/9ZVfJUfuS//aWN1IV/CoAAAA=',
  'base64',
)
const asWebP = (data: Buffer) => webpPrefix + data.toString('base64')
const vp8 = still.subarray(12)
function chunk(tag: string, data: Buffer) {
  const header = Buffer.alloc(8)
  header.write(tag)
  header.writeUInt32LE(data.length, 4)
  return Buffer.concat([header, data, Buffer.alloc(data.length % 2)])
}
function riff(...chunks: Buffer[]) {
  const file = Buffer.concat([Buffer.from('RIFF0000WEBP'), ...chunks])
  file.writeUInt32LE(file.length - 8, 4)
  return file
}
function extended(flags: number, width = 1, height = 1) {
  const header = Buffer.alloc(10)
  header.writeUInt32LE(flags)
  header.writeUIntLE(width - 1, 4, 3)
  header.writeUIntLE(height - 1, 7, 3)
  return chunk('VP8X', header)
}

test('单帧 VP8 可与同尺寸 JPEG 共存，ISLOOK 和 ISPACK 往返不重复压缩', async () => {
  const mixed = { before: asWebP(still), after: preview.after }
  const preset = { ...base, preview: mixed }
  assert.ok(validPreview(mixed))
  assert.deepEqual(makePreview(mixed.before, mixed.after), mixed)
  assert.deepEqual(native(preset), preset)
  const entries = await parsePack(await serializePack([{ preset }]))
  assert.deepEqual(entries[0].preset, preset)
  const wide = Buffer.from(still)
  wide.writeUInt16LE(2, 26)
  assert.equal(validPreview({ ...mixed, before: asWebP(wide) }), false)
  assert.deepEqual(native({ ...base, preview: { ...mixed, after: asWebP(wide) } }), base)
})

test('本机 WebP 抽取原 VP8 数据，不保留颜色配置、EXIF 或 XMP，外部只允许简单格式', () => {
  const clean = { before: asWebP(still), after: asWebP(still) }
  const icc = chunk('ICCP', Buffer.from('ICC'))
  const exif = chunk('EXIF', Buffer.from('Exif\0\0PRIVATE'))
  const xmp = chunk('XMP ', Buffer.from('Private location'))
  for (const file of [
    riff(extended(0x20), icc, vp8),
    riff(extended(0x08), vp8, exif),
    riff(extended(0x2c), icc, vp8, exif, xmp),
  ]) {
    const tagged = asWebP(file)
    assert.equal(validPreview({ ...clean, before: tagged }), false)
    assert.deepEqual(makePreview(tagged, clean.after), clean)
  }
  const badPad = Buffer.from(icc)
  badPad[badPad.length - 1] = 1
  for (const file of [
    riff(extended(0x20, 2), icc, vp8),
    riff(extended(0x20, 1, 2), icc, vp8),
    riff(extended(0x20), badPad, vp8),
    riff(extended(0x20), icc, icc, vp8),
    riff(extended(0x20), vp8, icc),
    riff(extended(0x20), vp8),
    riff(extended(0x08), vp8, exif, xmp),
    riff(extended(0x28), icc, vp8, exif, vp8),
    riff(extended(0x120), icc, vp8),
    riff(extended(0x22), icc, vp8),
    riff(extended(0x30), icc, vp8),
    riff(extended(0x00), vp8),
    riff(icc, vp8),
    riff(vp8, exif),
  ]) assert.equal(makePreview(asWebP(file), clean.after), undefined)
})

test('WebP 拒绝无效容器、动画、额外帧、错误标记和截断分区', () => {
  const change = (at: number, ...bytes: number[]) => {
    const broken = Buffer.from(still)
    broken.set(bytes, at)
    return broken
  }
  const forged = chunk('META', Buffer.from('PRIVATE'))
  const malformed = [
    ...Array.from({ length: still.length }, (_, n) => still.subarray(0, n)),
    Buffer.concat([still, Buffer.from('PRIVATE')]),
    change(0, 0), change(8, 0), change(12, 0),
    change(4, 0xff, 0xff, 0xff, 0xff),
    change(16, 0xff, 0xff, 0xff, 0xff),
    change(16, 47, 0, 0, 0).fill(4, 67), // nonzero odd-length chunk padding
    change(20, 0x11), // inter-frame
    change(20, 0x18), // reserved profile
    change(20, 0), // invisible
    change(20, 0x10, 0, 0), // empty first partition
    change(20, 0xf0, 0xff, 0xff), // partition extends beyond the image
    change(23, 0x9d, 0x01, 0x2b),
    change(26, 0, 0), change(28, 0, 0),
    change(26, 0x81, 2), change(28, 0x81, 2), // 641 px
    change(27, 0x40), change(29, 0x80), // scale flags
    change(30, 0x80), change(45, 1), change(67, 1),
    Buffer.from(still).fill(0, 30),
    riff(forged, vp8),
    riff(vp8, forged),
    riff(vp8, vp8),
    riff(chunk('VP8L', still.subarray(20))),
    riff(chunk('VP8 ', still.subarray(20, 30))),
    riff(chunk('VP8 ', still.subarray(20, 47))),
    riff(extended(2), chunk('ANIM', Buffer.alloc(6)), chunk('ANMF', vp8)),
    riff(extended(16), chunk('ALPH', Buffer.alloc(4)), vp8),
  ]
  for (const before of [
    ...malformed.map(asWebP),
    asWebP(still) + '\n',
    asWebP(still).slice(0, -1),
    asWebP(still).replace('image/webp', 'image/jpeg'),
    preview.before.replace('image/jpeg', 'image/webp'),
    webpPrefix + 'A'.repeat(4 * previewByteLimit / 3),
  ]) {
    assert.equal(validPreview({ before, after: preview.after }), false)
    assert.equal(makePreview(before, preview.after), undefined)
  }
})

test('本机缩略图移除 EXIF、ICC、注释，外部预览只接受无元数据、同尺寸且有界的完整 JPEG 对', () => {
  const extra = [0xff, 0xe1, 0, 5, 1, 2, 3, 0xff, 0xe2, 0, 3, 4, 0xff, 0xfe, 0, 3, 5]
  const tagged = url(jpeg(0x1f, 1, 1, extra))
  assert.deepEqual(makePreview(tagged, preview.after), preview)
  assert.equal(validPreview(preview), true)
  assert.equal(validPreview({ ...preview, before: tagged }), false)
  assert.equal(previewByteLimit, 192 * 1024)
  for (const before of [
    'https://example.org/a.jpg',
    'file:///private.jpg',
    preview.before.replace('jpeg', 'png'),
    prefix + btoa('<svg/>'),
    prefix + '@',
    preview.before + ' ',
    url([0xff, 0xd8, 0xff, 0xd9]),
    url(jpeg().slice(0, -1)),
    url([...jpeg(), 1]),
    url(jpeg(0x1f, 1, 1, [0xff, 0xe2, 0xff, 0xff])),
    url(jpeg(0x1f, 2, 1)),
    url(jpeg(0x1f, 0, 1)),
    prefix + 'A'.repeat(4 * previewByteLimit / 3),
  ]) {
    assert.equal(validPreview({ ...preview, before }), false)
    assert.equal(makePreview(before, preview.after), undefined)
  }
  for (const [width, height] of [[640, 480], [481, 640], [641, 1], [1, 641]]) {
    const before = url(jpeg(0x1f, width, height))
    assert.equal(validPreview({ before, after: before }), Math.max(width, height) <= 640)
  }
})

test('ISLOOK v2 独立校验参数和预览，拒绝伪造来源，XMP 不携带预览与本地信息', () => {
  const text = serializePreset(local)
  assert.equal(JSON.parse(text).version, 2)
  assert.doesNotMatch(text, /hubCode|local-only/)
  assert.deepEqual(parsePresetFile('one.islook', text).preset, { ...base, preview })
  assert.equal(local.hubCode, 'local-only')
  assert.throws(() => native(local), /字段/)
  assert.throws(() => native({ ...base, values: {}, preview }), /调整项/)
  assert.throws(() => native({ ...base, values: { exposure: 12 }, preview: {} }), /数值/)
  for (const broken of [null, [], { before: preview.before }, { ...preview, extra: 1 }, { ...preview, after: 'x' }]) {
    assert.deepEqual(native({ ...base, preview: broken }), base)
    const clean = serializePreset({ ...base, preview: broken } as Preset)
    assert.deepEqual(JSON.parse(clean).preset, base)
  }
  const xmp = xmpExport(local)
  assert.doesNotMatch(xmp.text!, /preview|data:image|local-only|hubCode/)
  assert.deepEqual(parsePresetFile(xmp.file, xmp.text!).preset, base)
})

test('ISPACK v2 校验覆盖双图，坏预览仅影响该项，混合导入、重名和改名均保留对应预览', async () => {
  const text = await serializePack([{ folder: '甲', preset: local }, { folder: '乙', preset: local }])
  const packet = JSON.parse(text)
  assert.equal(packet.version, 2)
  assert.doesNotMatch(text, /hubCode|local-only/)
  packet.entries[1].preset.preview.after = 'broken'
  await assert.rejects(parsePack(JSON.stringify(packet)), /校验/)
  packet.sha256 = Buffer.from(
    await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(packet.entries))),
  ).toString('hex')
  const files = [new File([JSON.stringify(packet)], 'two.ispack'), new File([serializePreset(local)], 'one.islook')]
  const { entries, failures } = await readFiles(files)
  assert.deepEqual(failures, [])
  const added = addEntries([], emptyShelf(), entries)
  assert.deepEqual(added.presets.map((p) => p.name), ['柔光', '柔光 (2)', '柔光 (3)'])
  assert.deepEqual(added.presets.map((p) => p.preview), [preview, undefined, preview])
  const next = editEntry(added.presets, added.shelf, 0, { name: '日光', folder: '乙' })
  assert.deepEqual(next.presets[0], { ...base, name: '日光', preview })
  assert.deepEqual(readShelf(JSON.stringify(next.shelf), next.presets), next.shelf)
})

test('双图和来源不改变人像分类，调整强度、组合及选取部分设置时不沿用原预览', () => {
  const skin = { ...local, values: { even: 12 } }
  assert.equal(kindOf(skin), 'portrait')
  assert.equal(partOf(skin, 'color'), undefined)
  assert.deepEqual(selectPresetParts(local, presetIncludes(local)), base)
  for (const preset of [
    scaledPreset(local, 50),
    stack({ preset: local, strength: 100 }, { preset: skin, strength: 100 })!,
  ]) {
    assert.equal(preset.hubCode, undefined)
    assert.equal(preset.preview, undefined)
  }
})

test('预览缓存只上传一次，SQLite 重开保留本地来源，缺图时仅去除预览', async (t) => {
  const db = openLibrary(':memory:', { rawExtensions: [] })
  t.after(() => db.close())
  const library = {
    projects: [{ name: '测试', id: 'p', current: '', photos: [] }],
    active: 'p',
    presets: [local, { ...local, name: '副本' }],
  }
  const session = createAssetSession()
  await session.save(library, async (packet) => {
    assert.equal(packet.editAssetsV1!.length, 2)
    assert.doesNotMatch(JSON.stringify(packet.presets), /data:image/)
    db.save(packet)
  })
  const fresh = createAssetSession()
  const packet = db.loadTransfer()
  const restored = fresh.restore(packet)
  assert.deepEqual(restored, library)
  restored.presets[0].name = '重命名'
  await fresh.save(restored, async (delta) => {
    assert.deepEqual(delta.editAssetsV1, [])
    assert.doesNotMatch(JSON.stringify(delta), /data:image/)
    db.save(delta)
  })
  assert.deepEqual(db.load(), restored)
  const damaged = createAssetSession().restore({ ...packet, editAssetsV1: packet.editAssetsV1.slice(0, 1) })
  assert.equal(damaged.presets[0].preview, undefined)
  assert.equal(damaged.presets[0].hubCode, local.hubCode)
  assert.deepEqual(damaged.presets[0].values, base.values)
  const inline = structuredClone(library)
  inline.presets[0].preview.after = 'invalid'
  assert.equal(createAssetSession().restore(inline).presets[0].preview, undefined)
  await fresh.save({ ...restored, presets: [] }, async (delta) => db.save(delta))
  assert.deepEqual(db.loadTransfer().editAssetsV1, [])
})
