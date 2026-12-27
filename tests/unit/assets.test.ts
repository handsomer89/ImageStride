import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { createAssetSession } from '../../src/platform/assets.ts'
import type { AssetTransfer } from '../../desktop/asset-fields.mjs'
import type { Library } from '../../src/core/model.ts'

const raster = (value: string) => ({ w: 64, h: 64, planes: 1, payload: value.repeat(65536) })
const lut = { name: '测试', enabled: true, strength: 80, size: 33, data: 'cube1.' + 'E'.repeat(65536) }
const thumb = 'data:image/png;base64,AA=='
const caption = '@imagestride:edit:1:' + 'a'.repeat(64)
function fixture(count = 3): Library {
  const edit = {
    lut,
    semantic: { map: raster('A'), layers: [{ bits: 1 }, { custom: raster('B') }] },
    background: { matte: raster('C') },
    repair: { patches: [{ map: raster('D') }, { map: raster('D') }] },
    complexion: { strength: 35, texture: 20, patches: [{ map: raster('D') }] },
    layers: [{ text: caption }],
  }
  const photos = Array.from({ length: count }, (_, i) => ({
    id: 'summer-' + i,
    thumb,
    name: 'test.jpg',
    edit: structuredClone(edit),
  }))
  return {
    active: 'album',
    projects: [{ id: 'album', name: caption, photos }],
    presets: [
      { name: '1', lut },
      { name: '2', lut: { ...lut, data: 'cube1.F' } },
    ],
  } as unknown as Library
}

type Session = ReturnType<typeof createAssetSession>

test('生成的透明图片只保存一份，图层名称和文字不解析，移动后重开复用引用', async () => {
  const lib = fixture(4)
  const src = 'data:image/png;base64,' + 'A'.repeat(102400)
  for (const p of lib.projects[0].photos)
    p.edit.layers = [
      { kind: 'image', id: 'a', name: caption, src },
      { kind: 'text', id: 'b', text: caption },
    ] as typeof p.edit.layers
  const session = createAssetSession()
  const packet = await encode(session, lib)
  assert.equal(packet.editAssetsV1?.filter(([, value]) => value === src).length, 1)
  assert.equal(packet.projects[0].photos[0].edit.layers?.[0].name, caption)
  assert.equal(packet.projects[0].photos[0].edit.layers?.[1].text, caption)
  const fresh = createAssetSession()
  const reopened = fresh.restore(packet)
  assert.deepEqual(reopened, lib)
  reopened.projects[0].photos[1].edit.layers![0].x = 0.24
  const saved = await encode(fresh, reopened)
  assert.deepEqual(saved.editAssetsV1, [])
  assert.equal(JSON.stringify(saved).includes(src), false)
})
async function encode(session: Session, library: Library) {
  let result!: AssetTransfer
  await session.save(library, async (packet) => {
    result = structuredClone(packet)
  })
  return result
}

test('读取时只清理损坏的可选预览，不重写照片标记或推断收藏', async () => {
  const lib = fixture(2)
  const { photos } = lib.projects[0]
  Object.assign(photos[0], { exported: true, label: '蓝', stars: 5 })
  Object.assign(photos[1], { favorite: true, copyOf: photos[0].id })
  const packet = await encode(createAssetSession(), lib)
  packet.presets[0].preview = { before: 'broken', after: 'broken' }
  const next = createAssetSession()
  const opened = next.restore(packet)
  assert.deepEqual(opened, lib)
  assert.ok(packet.presets[0].preview)
  const saved = await encode(next, opened)
  assert.equal(saved.projects[0].photos[0].favorite, undefined)
  assert.equal(saved.projects[0].photos[1].favorite, true)
  assert.deepEqual(saved.editAssetsV1, [])
})

test('首次保存只发送唯一数据，重复值、虚拟副本、预设和多个蒙版共用引用', async () => {
  const original = fixture(10)
  const before = structuredClone(original)
  const writer = createAssetSession()
  const packet = await encode(writer, original)
  assert.equal(packet.editAssetsV1?.length, 6)
  const edit = packet.projects[0].photos[0].edit
  assert.equal(edit.lut?.data, packet.presets[0].lut?.data)
  assert.equal(edit.repair?.patches[1].map.payload, edit.repair?.patches[0].map.payload)
  assert.equal(edit.complexion?.patches[0].map.payload, edit.repair?.patches[0].map.payload)
  assert.equal(packet.projects[0].name, caption)
  assert.equal(packet.projects[0].photos[0].thumb, thumb)
  assert.deepEqual(createAssetSession().restore(packet), before)
  assert.deepEqual(original, before, '不得将引用写回编辑器和撤销历史')

  const next = structuredClone(original)
  next.projects[0].photos[0].edit.lut!.strength = 52
  const delta = await encode(writer, next)
  assert.deepEqual(delta.editAssetsV1, [])
  assert.equal(delta.projects[0].photos[1].thumb, '')
  assert.ok(JSON.stringify(delta).length < JSON.stringify(next).length / 100)
  const second = createAssetSession()
  const fresh = second.restore(packet)
  assert.deepEqual((await encode(second, fresh)).editAssetsV1, [], '重新打开后立即保存也只发引用')
})

test('同一张自定义背景图在多张照片和重开后的目录中复用', async () => {
  const lib = fixture()
  for (const photo of lib.projects[0].photos) {
    Object.assign(photo.edit.background!, { mode: 'image', image: { ...raster('I'), planes: 4 } })
  }
  const writer = createAssetSession()
  const data = await encode(writer, lib)
  assert.equal(data.editAssetsV1?.filter(([, v]) => v === raster('I').payload).length, 1)
  assert.equal(
    data.projects[0].photos[0].edit.background!.image!.payload.startsWith('@imagestride:edit:'),
    true,
  )
  assert.deepEqual(createAssetSession().restore(data), lib)
  lib.projects[0].photos[0].edit.background!.imageX = 25
  assert.deepEqual((await encode(writer, lib)).editAssetsV1, [])
})

test('单张只更新发生改变的蒙版，移除后撤销需要重新发送已回收的数据', async () => {
  const writer = createAssetSession()
  const lib = fixture(2)
  await encode(writer, lib)
  const changed = structuredClone(lib)
  changed.projects[0].photos[0].edit.semantic!.layers[1].custom = raster('Z')
  const delta = await encode(writer, changed)
  assert.deepEqual(
    delta.editAssetsV1?.map(([, value]) => value),
    [raster('Z').payload],
  )
  const removed = structuredClone(changed)
  removed.projects[0].photos.shift()
  assert.deepEqual((await encode(writer, removed)).editAssetsV1, [])
  const undo = await encode(writer, changed)
  assert.equal(undo.projects[0].photos[0].thumb, thumb)
  assert.equal(undo.projects[0].photos[1].thumb, '')
  assert.deepEqual(undo.editAssetsV1, delta.editAssetsV1)
})

test('发送失败不推进已确认快照，新内容重试时仍附带原始数据', async () => {
  const session = createAssetSession()
  const lib = fixture()
  await encode(session, lib)
  const next = structuredClone(lib)
  next.presets[0].lut!.data = 'cube1.NEW'
  await assert.rejects(
    session.save(next, async () => {
      throw Error('写入失败')
    }),
    /写入失败/,
  )
  const retry = await encode(session, next)
  assert.deepEqual(
    retry.editAssetsV1?.map(([, payload]) => payload),
    ['cube1.NEW'],
  )
  assert.deepEqual((await encode(session, next)).editAssetsV1, [])
})

test('拒绝悬空引用，旧内联值需要在首次保存时迁移，字段以外的字符串原样保留', async () => {
  const session = createAssetSession()
  const inline = fixture(1)
  const opened = session.restore(inline)
  assert.deepEqual(opened, inline)
  const migrated = await encode(session, opened)
  assert.equal(migrated.editAssetsV1?.length, 6)
  assert.throws(() => session.restore({ ...migrated, editAssetsV1: [] }), /数据不完整/)
  await assert.rejects(encode(session, migrated), /尚未还原/)
  assert.deepEqual((await encode(session, opened)).editAssetsV1, [])
})
