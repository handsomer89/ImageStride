import { test } from 'node:test'
import assert from 'node:assert/strict'
import { looks, scaledPreset, type Preset } from '../../src/core/model.ts'
import { parsePresetFile, serializePreset } from '../../src/core/presetFiles.ts'
import { xmpExport } from '../../src/core/presets/xmpExport.ts'
import { lookGroups } from '../../src/core/presets/catalog.ts'
import {
  addEntries,
  changeFolder,
  editEntry,
  emptyShelf,
  kindOf,
  mainFolder,
  moveEntries,
  partOf,
  placeImports,
  readShelf,
  recommended,
  recordUsage,
  stack,
  toggleFavorite,
  userItems,
  visibleItems,
} from '../../src/core/presets/library.ts'
import {
  byteLimit,
  codeLimit,
  itemLimit,
  parseCode,
  parsePack,
  readFiles,
  serializePack,
  shareCode,
} from '../../src/core/presets/exchange.ts'

const color: Preset = { name: '暖色', values: { exposure: 0.6, temp: 0, shadows: 22 } }
const skin: Preset = {
  name: '肤色',
  values: { even: 14 },
  portrait: { acne: 33, spots: 0 },
  repair: { mode: 'hybrid', protect: true },
}
const jsonClone = (p: unknown) => JSON.parse(JSON.stringify(p))
const slot = (preset: Preset, strength = 100) => ({ preset, strength })

test('16 类 76 款内置方案名称互不重复，含旧版全部预设和分级、降噪、修肤、光影等可计算效果', () => {
  assert.equal(lookGroups.length, 16)
  assert.equal(recommended.length, 76)
  assert.equal(new Set(recommended.map((item) => item.id)).size, recommended.length)
  for (const previous of looks) assert.ok(recommended.some((item) => item.preset === previous))
  for (const key of [
    'portrait',
    'mixer',
    'lighting',
    'develop',
    'finish',
    'curves',
    'background',
    'repair',
    'complexion',
    'garment',
    'guard',
    'semantic',
  ] as const)
    assert.ok(
      recommended.some((item) => item.preset[key]),
      key,
    )
  for (const item of recommended) {
    const { preset: p } = item
    assert.deepEqual(parsePresetFile('a.islook', serializePreset(p)).preset, p)
    assert.equal(kindOf(p), item.kind)
    const half = scaledPreset(p, 50)
    assert.deepEqual(parsePresetFile('a.islook', serializePreset(half)).preset, jsonClone(half))
    const combined = stack(slot(p), slot(p))
    assert.deepEqual(jsonClone(combined), p)
  }
})

test('色彩和人像分开叠加，保留显式的零值、保护设置和后调色强度，不改动原预设', () => {
  const graded = recommended.find((item) => item.preset.finish)!.preset
  const mixed = { ...graded, ...skin, name: '混合', values: { ...skin.values, ...color.values } }
  const before = jsonClone(mixed)
  assert.equal(kindOf(mixed), 'full')
  assert.equal(partOf(color, 'portrait'), undefined)
  assert.equal(partOf(skin, 'color'), undefined)
  assert.deepEqual(partOf(mixed, 'portrait'), { ...skin, name: '混合' })
  const merged = stack(slot(mixed, 50), slot(skin, 25))!
  assert.deepEqual(merged.values, { exposure: 0.3, temp: 0, shadows: 11, even: 4 })
  assert.deepEqual(merged.portrait, { acne: 8, spots: 0 })
  assert.deepEqual(merged.repair, skin.repair)
  assert.equal(merged.finish!.strength, 50)
  assert.equal(merged.name, '混合＋肤色')
  assert.ok(serializePreset(merged).includes('finish'))
  assert.deepEqual(mixed, before)
  assert.equal(stack(slot(color, 0), slot(skin, 0)), undefined)
  assert.deepEqual(stack(slot(color, 0), slot(skin)), skin)
  assert.equal(stack(slot(skin), slot(color)), undefined)
  const named = stack(
    slot({ ...color, name: '小'.repeat(9) + '🌷' }),
    slot({ ...skin, name: '雪'.repeat(17) }),
  )!
  assert.ok(named.name.length <= 20 && !named.name.includes('\ud83c＋'))
})

test('新增、改名、移动、删除分类保留模板，重名不覆盖旧版条目', () => {
  const shelf = changeFolder(emptyShelf(), undefined, '外景')
  const initial = addEntries([], shelf, [
    { preset: color, folder: '外景' },
    { preset: skin },
    { preset: color },
  ])
  assert.deepEqual(
    initial.presets.map((p) => p.name),
    ['暖色', '肤色', '暖色 (2)'],
  )
  const renamed = changeFolder(initial.shelf, '外景', '山海')
  assert.equal(renamed.placement[initial.id], '山海')
  const starred = recordUsage(toggleFavorite(renamed, initial.id), [initial.id])
  const edit = editEntry(initial.presets, starred, 0, { name: '海边', folder: mainFolder })
  assert.equal(edit.presets[0].name, '海边')
  assert.deepEqual(edit.shelf.favorites, [edit.id])
  assert.deepEqual(edit.shelf.recent, [edit.id])
  assert.equal(edit.shelf.placement[edit.id], undefined)
  assert.equal(initial.presets[0].name, '暖色')
  const clear = changeFolder(starred, '山海', undefined)
  assert.deepEqual(clear.folders, [])
  assert.deepEqual(clear.placement, {})
  assert.deepEqual(clear.favorites, [initial.id])
  assert.throws(() => changeFolder(shelf, undefined, '外景'))
  assert.throws(() => changeFolder(shelf, undefined, '../path'))
  assert.throws(() => changeFolder(shelf, undefined, mainFolder))
  assert.throws(() => editEntry(initial.presets, shelf, 1, { name: '暖色', folder: '外景' }))
  assert.throws(() => editEntry(initial.presets, shelf, 1, { name: '想法', folder: '不存在' }))
  const removed = editEntry(edit.presets, edit.shelf, 0)
  assert.deepEqual(removed.shelf.favorites, [])
  assert.deepEqual(removed.shelf.recent, [])
  assert.equal(removed.presets.length, 2)
})

test('旧版同名预设的收藏与分类分别跟随原条目，删除时不会误选旁边的人像配方', () => {
  const presets = [{ ...skin, name: color.name }, color]
  const shelf = changeFolder(emptyShelf(), undefined, '工作照')
  const [first, second] = userItems(presets, shelf)
  assert.notEqual(first.id, second.id)
  shelf.placement[first.id] = '工作照'
  shelf.favorites = [first.id]
  shelf.recent = [second.id]
  const changes = editEntry(presets, shelf, 1)
  const [saved] = userItems(changes.presets, changes.shelf)
  assert.deepEqual(changes.shelf.favorites, [saved.id])
  assert.deepEqual(changes.shelf.recent, [])
  assert.equal(saved.folder, '工作照')
  assert.deepEqual(saved.preset.values, skin.values)
})

test('分类位置与分类改名一并生效，删除空分类或非空分类都保留原始参数、收藏和最近记录', () => {
  const start = addEntries([], emptyShelf(), [
    { folder: '自用', preset: color },
    { folder: '新品', preset: skin },
  ])
  const prior = recordUsage(toggleFavorite(start.shelf, start.id), [start.id])
  const empty = changeFolder(prior, undefined, '活动', 1)
  assert.deepEqual(empty.folders, ['自用', '活动', '新品'])
  assert.deepEqual(changeFolder(empty, '活动', undefined), prior)
  const moved = changeFolder(empty, '自用', '婚礼', 2)
  assert.deepEqual(moved.folders, ['活动', '新品', '婚礼'])
  assert.equal(moved.placement[start.id], '婚礼')
  assert.equal(prior.placement[start.id], '自用')
  const cleared = changeFolder(moved, '婚礼', undefined)
  assert.equal(userItems(start.presets, cleared)[0].folder, mainFolder)
  assert.deepEqual(cleared.recent, [start.id])
  assert.deepEqual(cleared.favorites, [start.id])
  assert.deepEqual(start.presets, [color, skin])
  for (const n of [-1, 3, NaN, 0.5]) assert.throws(() => changeFolder(moved, '婚礼', '新名', n), /位置/)
  assert.deepEqual(moved.folders, ['活动', '新品', '婚礼'])
})

test('分类筛选叠加多词与类型，按自然数字名称、收藏和最近组内排序不改保存顺序', () => {
  const start = addEntries([], emptyShelf(), [
    { folder: '外景', preset: color },
    { folder: '室内', preset: { ...color, name: '写真 10' } },
    { folder: '室内', preset: { ...skin, name: '写真 2' } },
    { folder: '室内', preset: { ...color, name: '写真 1' } },
    { preset: skin },
  ])
  const shelf = changeFolder(start.shelf, '室内', '室内', 0)
  const original = userItems(start.presets, shelf)
  const names = (items: typeof original) => items.map((item) => item.preset.name)
  const before = jsonClone(original)
  const sorted = (order: typeof shelf.order) => visibleItems('mine', original, { ...shelf, order }, 'all', '')
  assert.deepEqual(names(sorted('added')), ['写真 10', '写真 2', '写真 1', '暖色', '肤色'])
  assert.deepEqual(names(sorted('name')), ['写真 1', '写真 2', '写真 10', '暖色', '肤色'])
  assert.deepEqual(names(sorted('reverse')), ['写真 10', '写真 2', '写真 1', '暖色', '肤色'])
  shelf.favorites = [original[3].id, original[1].id]
  shelf.recent = [original[2].id, original[3].id]
  assert.deepEqual(names(sorted('recent')), ['写真 2', '写真 1', '写真 10', '暖色', '肤色'])
  assert.deepEqual(names(sorted('favorites')), ['写真 1', '写真 10', '写真 2', '暖色', '肤色'])
  assert.deepEqual(names(visibleItems('mine', original, shelf, 'portrait', '写真 人像', '室内')), ['写真 2'])
  assert.deepEqual(names(visibleItems('mine', original, shelf, 'all', '', mainFolder)), ['肤色'])
  assert.deepEqual(visibleItems('mine', original, shelf, 'color', '写真', '外景'), [])
  assert.deepEqual(original, before)
  for (const item of sorted('name')) assert.equal(item.preset, start.presets[item.index!])
})

test('同名模板按独立标识批量移入、移出，失效条目中止整批且不改变原有归类', () => {
  const presets = [skin, skin, color]
  const first = changeFolder(emptyShelf(), undefined, '模板')
  const mine = userItems(presets, first)
  const ids = [mine[0].id, mine[2].id]
  const state = recordUsage(toggleFavorite(first, mine[1].id), ids)
  const moved = moveEntries(presets, state, ids, '模板')
  assert.deepEqual(
    userItems(presets, moved).map((item) => item.folder),
    ['模板', mainFolder, '模板'],
  )
  assert.deepEqual(moved.recent, ids)
  assert.deepEqual(moved.favorites, [mine[1].id])
  assert.deepEqual(moveEntries(presets, moved, ids, mainFolder), state)
  assert.throws(() => moveEntries(presets, state, [], '模板'))
  assert.throws(() => moveEntries(presets, state, ids, '已不存在'))
  assert.throws(() => moveEntries(presets, state, [...ids, recommended[0].id], '模板'))
  assert.deepEqual(state.placement, {})
  assert.deepEqual(presets, [skin, skin, color])
})

test('旧版索引迁移默认保持添加顺序，异常排序值回退，导入单文件遵循当前分类且不重分组预设包', () => {
  const shelf = changeFolder(emptyShelf(), undefined, '本地')
  const incoming = [
    { preset: skin },
    { folder: mainFolder, preset: color },
    { folder: '分享', preset: color },
  ]
  const added = addEntries([], shelf, placeImports(incoming, '本地'))
  assert.deepEqual(
    userItems(added.presets, added.shelf).map((item) => item.folder),
    ['本地', mainFolder, '分享'],
  )
  assert.deepEqual(placeImports(incoming)[0], { preset: skin })
  const prior = jsonClone(added.shelf)
  delete prior.order
  const restore = (order?: unknown) => readShelf(JSON.stringify({ ...prior, order }), added.presets)
  assert.deepEqual(restore(), added.shelf)
  assert.deepEqual(restore('__proto__'), added.shelf)
  assert.deepEqual(restore(['reverse']), added.shelf)
  assert.deepEqual(restore('name'), { ...added.shelf, order: 'name' })
})

test('归档元数据仅接受有效本地键，搜索可按分类和多词缩小，最近只保留20项', () => {
  const all = recommended.map((item) => item.id)
  const page = recordUsage(emptyShelf(), all)
  page.favorites = [all[1], all[0], all[1], '__proto__']
  page.folders = ['有效分类', 'https://example.org', '有效分类']
  page.placement = { x: '有效分类' }
  const restored = readShelf(JSON.stringify(page), [])
  assert.deepEqual(restored.folders, ['有效分类'])
  assert.deepEqual(restored.placement, {})
  assert.deepEqual(restored.recent, all.slice(0, 20))
  assert.deepEqual(restored.favorites, [all[1], all[0]])
  assert.deepEqual(
    visibleItems('favorites', [], restored, 'all', '').map((i) => i.id),
    [all[1], all[0]],
  )
  assert.deepEqual(
    visibleItems('recommended', [], restored, 'color', '婚礼 高感').map((i) => i.preset.name),
    ['高感夜宴'],
  )
  assert.equal(visibleItems('recommended', [], restored, 'portrait', '近景精修').length, 1)
  assert.equal(visibleItems('recommended', [], restored, 'full', '人像精修').length, 1)
  assert.equal(visibleItems('recommended', [], restored, 'full', '仪式柔光').length, 1)
  assert.deepEqual(readShelf('{', []), emptyShelf())
  assert.deepEqual(readShelf('null', []), emptyShelf())
})

test('分享包和单个离线口令可往返所有内置参数，分类随包保留，照片与元数据不写入', async () => {
  const packet = await serializePack(recommended)
  assert.deepEqual(
    await parsePack(packet),
    recommended.map(({ preset, folder }) => ({ preset, folder })),
  )
  assert.ok(!packet.match(/favorites|recent|placement|thumb|landmarks|"id":|libraryId/))
  for (const { preset } of recommended) {
    const code = await shareCode(preset)
    assert.match(code, /^IS1\.[A-Za-z0-9_-]+\.[0-9a-f]{16}$/)
    assert.deepEqual(await parseCode('  ' + code.slice(0, 10) + '\n' + code.slice(10) + ' '), [{ preset }])
  }
  const group = await shareCode(recommended)
  assert.deepEqual(await parseCode(group), await parsePack(packet))
})

test('XMP 可重新导入内置调色、降噪、颜色分级等通用项，纯人像不生成空文件', () => {
  const colorOnly = recommended.filter(({ preset }) => xmpExport(preset).text)
  assert.ok(colorOnly.length >= 40)
  for (const { preset } of colorOnly) {
    const { text, file, skipped } = xmpExport(preset)
    assert.match(file, /^ImageStride-.*\.xmp$/)
    const parsed = parsePresetFile(file, text!)
    assert.equal(parsed.preset.name, preset.name)
    assert.deepEqual(parsed.skipped, [])
    assert.equal(parsed.preset.values.smooth, undefined)
    assert.equal(parsed.preset.portrait, undefined)
    assert.equal(parsed.preset.background, undefined)
    if (!skipped.length) assert.deepEqual(parsed.preset, preset)
  }
  assert.equal(xmpExport(skin).text, undefined)
  const source = { ...color, name: '明月 & 风', portrait: { acne: 57 } }
  const { text, skipped } = xmpExport(source)
  assert.match(text!, /明月 &amp; 风/)
  assert.deepEqual(skipped, ['人像精修'])
  assert.deepEqual(parsePresetFile('color.xmp', text!).preset, { name: source.name, values: color.values })
  assert.throws(() => xmpExport({ ...source, name: '<invalid>' }))
})

test('篡改、外链、人物定位、项目 ID、过深或越界数据一律不得进入本机预设库', async () => {
  const blob = await serializePack([{ preset: color }])
  await assert.rejects(parsePack(blob.replace('暖色', '冷色')), /校验/)
  await assert.rejects(parsePack(blob.slice(1)), /无法/)
  await assert.rejects(parsePack(blob.replace('"version":1', '"version":3')), /版本/)
  await assert.rejects(parsePack(' '.repeat(byteLimit + 1)), /超过/)
  await assert.rejects(serializePack([]), /128/)
  await assert.rejects(serializePack(Array.from({ length: itemLimit + 1 }, () => ({ preset: skin }))), /128/)
  await assert.rejects(serializePack([{ preset: color, folder: 'C:/invalid' }]))
  const dirty = { ...skin, identity: 'test', landmarks: [{ x: 1, y: 1 }] }
  await assert.rejects(serializePack([{ preset: dirty }]))
  await assert.rejects(shareCode(dirty))
  const packet = JSON.parse(blob)
  packet.entries[0].preset = dirty
  packet.sha256 = Buffer.from(
    await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(packet.entries))),
  ).toString('hex')
  await assert.rejects(parsePack(JSON.stringify(packet)), /字段/)
  const code = await shareCode(skin)
  await assert.rejects(parseCode(code.slice(0, -1) + (code.endsWith('0') ? '1' : '0')), /校验/)
  await assert.rejects(parseCode('https://example.org/'), /IS1/)
  await assert.rejects(parseCode('x'.repeat(codeLimit + 1)), /过长/)
})

test('多文件导入顺序与选择一致，单个文件出错不污染同批有效条目，合并后统一去重', async () => {
  const pack = await serializePack([
    { preset: color, folder: '家人' },
    { preset: color, folder: '会议' },
  ])
  const xmp =
    '<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:crs="http://ns.adobe.com/camera-raw-settings/1.0/" crs:Exposure2012="+0.1" /></rdf:RDF>'
  const files = [
    new File([pack], 'a.ispack'),
    new File(['{bad'], 'broken.ispack'),
    new File([serializePreset(skin)], 'b.islook'),
    new File([xmp], 'warm.xmp'),
  ]
  const { entries, failures, xmp: x } = await readFiles(files)
  assert.equal(x, 1)
  assert.equal(failures.length, 1)
  assert.equal(entries.length, 4)
  const next = addEntries([color], emptyShelf(), entries)
  assert.deepEqual(
    next.incoming.map((p) => p.name),
    ['暖色 (2)', '暖色 (3)', '肤色', 'warm'],
  )
  assert.deepEqual(
    userItems(next.presets, next.shelf).map((i) => i.folder),
    ['家人', '会议', mainFolder, mainFolder, mainFolder],
  )
  await assert.rejects(readFiles(Array(65).fill(files[0])), /64/)
  await assert.rejects(readFiles([new File([new Uint8Array(byteLimit + 1)], 'large.ispack')]), /8 MiB/)
})
