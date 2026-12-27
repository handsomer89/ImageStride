import { test } from 'node:test'
import assert from 'node:assert/strict'
import { scaledPreset, type Preset } from '../../src/core/model.ts'
import { parsePresetFile, serializePreset } from '../../src/core/presetFiles.ts'
import { xmpExport } from '../../src/core/presets/xmpExport.ts'
import { lookGroups } from '../../src/core/presets/catalog.ts'
import { validPreview } from '../../src/core/presets/preview.ts'
import { defaultFinish } from '../../src/engine/finishing/settings.ts'
import {
  addEntries,
  changeFolder,
  editEntry,
  emptyShelf,
  initializePresets,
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
import { byteLimit, itemLimit, parsePack, readFiles, serializePack } from '../../src/core/presets/exchange.ts'

const color: Preset = { name: '暖色', values: { exposure: 0.6, temp: 0, shadows: 22 } }
const skin: Preset = {
  name: '肤色',
  values: { even: 14 },
  portrait: { acne: 33, spots: 0 },
  repair: { mode: 'hybrid', protect: true },
}
const jsonClone = (p: unknown) => JSON.parse(JSON.stringify(p))
const slot = (preset: Preset, strength = 100) => ({ preset, strength })

test('七款基础预设沿用原收藏键，共用一张练习原图并各自附带可移植的效果图', () => {
  assert.deepEqual(
    lookGroups.map((g) => g.name),
    ['一键出片'],
  )
  assert.deepEqual(
    recommended.map((item) => item.id),
    ['r/合照自然精修', 'r/轻修留纹', 'r/人像精修', 'r/晨雾白纱', 'r/落日余温', 'r/奶油柔光', 'r/经典黑白'],
  )
  assert.equal(new Set(recommended.map(({ preset }) => preset.preview?.before)).size, 1)
  assert.equal(new Set(recommended.map(({ preset }) => preset.preview?.after)).size, recommended.length)
  assert.equal(new Set(recommended.map(({ preset }) => preset.hubCode)).size, recommended.length)
  for (const item of recommended) {
    const { preset: p } = item
    assert.ok(validPreview(p.preview), p.name)
    assert.notEqual(p.preview.before, p.preview.after)
    const { hubCode, ...portable } = p
    assert.match(hubCode!, /^IS2\.P\.[a-z][a-z0-9-]*\.1$/)
    const { preview: _preview, keywords, ...recipe } = portable
    assert.ok(keywords?.length, p.name)
    assert.deepEqual(parsePresetFile('a.islook', serializePreset(p)).preset, portable)
    assert.equal(kindOf(p), item.kind)
    const half = scaledPreset(p, 50)
    assert.equal(half.preview, undefined)
    assert.equal(half.hubCode, undefined)
    assert.equal(half.keywords, undefined)
    assert.deepEqual(parsePresetFile('a.islook', serializePreset(half)).preset, jsonClone(half))
    const combined = stack(slot(p), slot(p))
    assert.deepEqual(jsonClone(combined), recipe)
  }
})

test('色彩和人像分开叠加，保留显式的零值、保护设置和后调色强度，不改动原预设', () => {
  const finish = defaultFinish()
  finish.grade.shadows.saturation = 10
  const mixed = { finish, ...skin, name: '混合', values: { ...skin.values, ...color.values } }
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

test('同名预设的收藏与分类分别跟随原条目，删除时不会误选旁边的人像配方', () => {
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

test('整包导入只扫描一次现有名称，归类和恢复索引不读取调整参数', () => {
  let reads = 0
  const existing: Preset[] = Array.from({ length: 2000 }, (_, i) => ({
    get name() {
      reads++
      return 'S' + i
    },
    get values(): Preset['values'] {
      return assert.fail('索引操作无需检查已有配方的参数')
    },
  }))
  const inputs = ['S0 (2)', 'S0 (2)', 's0']
  const batch = Array.from({ length: itemLimit }, (_, i) => ({
    folder: '户外',
    preset: { ...color, name: inputs[i] ?? '新配方' + i },
  }))
  const { incoming, presets, shelf, id } = addEntries(existing, emptyShelf(), batch)
  assert.equal(reads, existing.length)
  assert.equal(incoming.length, itemLimit)
  assert.deepEqual(incoming.slice(0, 3).map((p) => p.name), ['S0 (2)', 'S0 (3)', 's0 (4)'])
  assert.equal(id, userItems(incoming, shelf)[0].id)
  const restored = readShelf(JSON.stringify(shelf), presets)
  assert.deepEqual(restored, shelf)
  assert.equal(restored.placement[id!], '户外')
  const moved = moveEntries(presets, restored, [id!], mainFolder)
  assert.equal(moved.placement[id!], undefined)
  assert.equal(editEntry(presets, moved, 0).presets.length, presets.length - 1)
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

test('初始内容仅写入本地一次，删空后重启、收藏、历史与分类均不会重新引入', () => {
  const seeded = initializePresets({ projects: [], active: '', presets: [] }, emptyShelf())
  const rows = userItems(seeded.library.presets, seeded.shelf)
  assert.equal(rows.length, 7)
  assert.ok(rows.every((row, i) => row.index === i && row.folder === '一键出片'))
  let shelf = recordUsage(toggleFavorite(seeded.shelf, rows[0].id), [rows[0].id])
  let presets = seeded.library.presets
  while (presets.length) ({ presets, shelf } = editEntry(presets, shelf, 0))
  const saved = initializePresets(
    jsonClone({ ...seeded.library, presets }),
    readShelf(JSON.stringify(shelf), presets),
  )
  assert.deepEqual(saved.library.presets, [])
  assert.deepEqual(saved.shelf.favorites, [])
  assert.deepEqual(saved.shelf.recent, [])
})

test('归档元数据仅接受有效本地键，搜索可按分类和多词缩小，最近只保留20项', () => {
  const mine = Array.from({ length: 20 }, (_, i) => ({ ...skin, name: '试片' + i }))
  mine.push(...recommended.map((item) => item.preset))
  const local = userItems(mine, emptyShelf())
  const all = local.map((item) => item.id)
  const page = recordUsage(emptyShelf(), all)
  page.favorites = [all[1], all[0], all[1], '__proto__']
  page.folders = ['有效分类', 'https://example.org', '有效分类']
  page.placement = { x: '有效分类' }
  const restored = readShelf(JSON.stringify(page), mine)
  assert.deepEqual(restored.folders, ['有效分类'])
  assert.deepEqual(restored.placement, {})
  assert.deepEqual(restored.recent, all.slice(0, 20))
  assert.deepEqual(restored.favorites, [all[1], all[0]])
  assert.deepEqual(
    visibleItems('favorites', local, restored, 'all', '').map((i) => i.id),
    [all[1], all[0]],
  )
  assert.deepEqual(
    visibleItems('mine', recommended, restored, 'color', '一键出片 白纱').map((i) => i.preset.name),
    ['晨雾白纱'],
  )
  assert.equal(visibleItems('mine', recommended, restored, 'portrait', '轻修留纹').length, 1)
  assert.equal(visibleItems('mine', recommended, restored, 'full', '人像精修').length, 1)
  assert.equal(visibleItems('mine', recommended, restored, 'full', '合照自然精修').length, 1)
  assert.deepEqual(readShelf('{', []), emptyShelf())
  assert.deepEqual(readShelf('null', []), emptyShelf())
})

test('预设包可往返所有内置参数，分类随包保留，本地状态与定位数据不写入', async () => {
  const packet = await serializePack(recommended)
  assert.deepEqual(
    await parsePack(packet),
    recommended.map(({ preset: { hubCode: _code, ...preset }, folder }) => ({ preset, folder })),
  )
  assert.ok(!packet.match(/favorites|recent|placement|thumb|landmarks|"id":|libraryId|hubCode/))
})

test('XMP 可重新导入内置调色、降噪等通用项，不嵌入预览，纯人像不生成空文件', () => {
  const colorOnly = recommended.filter(({ preset }) => xmpExport(preset).text)
  assert.equal(colorOnly.length, 6)
  for (const { preset } of colorOnly) {
    const { text, file, skipped } = xmpExport(preset)
    assert.match(file, /^ImageStride-.*\.xmp$/)
    const parsed = parsePresetFile(file, text!)
    assert.equal(parsed.preset.name, preset.name)
    assert.deepEqual(parsed.skipped, [])
    assert.equal(parsed.preset.values.smooth, undefined)
    assert.equal(parsed.preset.portrait, undefined)
    assert.equal(parsed.preset.background, undefined)
    assert.doesNotMatch(text!, /data:image|preview|hubCode|keywords/)
    const { preview: _preview, hubCode: _code, keywords: _keywords, ...recipe } = preset
    if (!skipped.length) assert.deepEqual(parsed.preset, recipe)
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
  await assert.rejects(parsePack(blob.replace('"version":2', '"version":1')), /版本/)
  await assert.rejects(parsePack(' '.repeat(byteLimit + 1)), /超过/)
  await assert.rejects(serializePack([]), /128/)
  await assert.rejects(serializePack(Array.from({ length: itemLimit + 1 }, () => ({ preset: skin }))), /128/)
  await assert.rejects(serializePack([{ preset: color, folder: 'C:/invalid' }]))
  const dirty = { ...skin, identity: 'test', landmarks: [{ x: 1, y: 1 }] }
  await assert.rejects(serializePack([{ preset: dirty }]))
  const packet = JSON.parse(blob)
  packet.entries[0].preset = dirty
  packet.sha256 = Buffer.from(
    await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(packet.entries))),
  ).toString('hex')
  await assert.rejects(parsePack(JSON.stringify(packet)), /字段/)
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
