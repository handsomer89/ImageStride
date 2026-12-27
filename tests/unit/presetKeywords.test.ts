import assert from 'node:assert/strict'
import { test } from 'node:test'
import { blank, copyValues, scaledPreset, type Preset, type Project } from '../../src/core/model.ts'
import { prepareChange } from '../../src/core/photoHistory.ts'
import { parsePresetFile, serializePreset } from '../../src/core/presetFiles.ts'
import { presetIncludes, selectPresetParts } from '../../src/core/presets/capture.ts'
import { parsePack, serializePack } from '../../src/core/presets/exchange.ts'
import { normalizeKeywords, suggestKeywords } from '../../src/core/presets/keywords.ts'
import {
  addEntries,
  editEntry,
  emptyShelf,
  kindOf,
  mainFolder,
  partOf,
  stack,
  userItems,
  visibleItems,
} from '../../src/core/presets/library.ts'
import { xmpExport } from '../../src/core/presets/xmpExport.ts'
import { developDefaults } from '../../src/engine/develop/settings.ts'

const base: Preset = { name: '落日', values: { exposure: 0.2 } }
const tagged = { ...base, keywords: ['初夏', 'Film'], hubCode: 'IS2.P.sunset.1' }

test('关键词按分隔符拆分，忽略路径、控制符及超长条目，保留首次拼写和前 12 个有效词', () => {
  const input = ' #初夏, Film，film、户外;写真；逆光\t白纱\n晴天＃儿童#海边 '
  assert.deepEqual(normalizeKeywords(input), ['初夏', 'Film', '户外', '写真', '逆光', '白纱', '晴天', '儿童', '海边'])
  const long = '🌤'.repeat(16)
  const words = Object.freeze([
    'C:\\private', '../照片', '..', 'www.example', 'https://foo', 'ab\u0000c', 'a\u202eb', 'a\u007fb',
    null, false, 1, {}, ['意外嵌套'], long, long + 'X', '合法、晴天', '合法',
  ])
  assert.deepEqual(normalizeKeywords(words), [long, '合法', '晴天'])
  assert.deepEqual(normalizeKeywords(undefined), [])
  const many = Array.from({ length: 18 }, (_, i) => '词' + i)
  assert.deepEqual(normalizeKeywords(['bad/path', ...many]), many.slice(0, 12))
})

test('建议词结合名称、分类和实际效果，不从已有标签、重名编号和占位分类生成', () => {
  const preset = {
    name: '练习 · 海边合照 (2)',
    values: { temp: 6, smooth: 25 },
    develop: { ...developDefaults, fbdd: 1 },
  }
  const suggested = suggestKeywords(preset, '户外')
  for (const word of ['海边合照', '合照', '户外', '磨皮', '人像', '暖调', 'RAW', '降噪'])
    assert.ok(suggested.includes(word), word)
  assert.deepEqual(suggested, suggestKeywords({ ...preset, keywords: ['自定义'] }, '户外'))
  assert.deepEqual(suggested, normalizeKeywords(suggested))
  const mono = suggestKeywords({ name: '冬日 · 旧相册', values: { temp: -8, saturation: -100 } }, mainFolder)
  assert.ok(mono.includes('黑白'))
  assert.ok(!mono.some((word) => [mainFolder, '冷调', '·'].includes(word)))
})

test('ISLOOK 和 ISPACK 保留有效关键词、明确清空与未填写的差异，关键词不能替代参数或进入 XMP', async () => {
  const edited = { ...tagged, keywords: ['初夏', 'film', 'FILM', 'bad/path'] }
  const saved = { ...base, keywords: ['初夏', 'film'] }
  const cleared = { ...base, keywords: [] }
  const text = serializePreset(edited)
  assert.deepEqual(parsePresetFile('test.islook', text).preset, saved)
  assert.deepEqual(edited.keywords, ['初夏', 'film', 'FILM', 'bad/path'])
  const input = JSON.parse(text)
  input.preset.keywords = ['#初夏', {}, 'bad/path', 'film']
  assert.deepEqual(parsePresetFile('test.islook', JSON.stringify(input)).preset, saved)
  input.preset.values = { keywords: ['错误位置'] }
  assert.throws(() => parsePresetFile('test.islook', JSON.stringify(input)))
  assert.throws(() => serializePreset({ ...edited, values: {} }), /调整项/)
  const pack = await serializePack([edited, cleared, base].map((preset) => ({ preset, folder: '作品' })))
  assert.deepEqual((await parsePack(pack)).map((row) => row.preset), [saved, cleared, base])
  await assert.rejects(parsePack(pack.replace('初夏', '仲夏')), /校验/)
  assert.doesNotMatch(xmpExport(tagged).text!, /keywords|初夏|Film/)
})

test('全部、收藏、历史可跨分类、名称、效果和标签匹配多个词，未设关键词仍能搜到原参数', () => {
  const { presets, shelf } = addEntries([], emptyShelf(), [
    { preset: tagged, folder: '外拍' },
    { preset: { name: '夏日', values: { even: 20 }, cropRatio: 0.8 } },
  ])
  const items = userItems(presets, shelf)
  shelf.favorites = shelf.recent = items.map((item) => item.id)
  for (const page of ['mine', 'favorites', 'recent'] as const) {
    const find = (q: string) => visibleItems(page, items, shelf, 'all', q)
    assert.deepEqual(find('外拍 #初夏、#FILM；落日 曝光'), [items[0]])
    assert.deepEqual(find('夏日 #Film'), [])
    assert.deepEqual(find('肤色 4:5'), [items[1]])
    assert.deepEqual(find('  #，'), items)
  }
})

test('本地移分类保留口令和关键词，显式改名或改词解除原口令，不改动源对象', () => {
  const { presets, shelf } = addEntries([], emptyShelf(), [{ preset: tagged, folder: '外拍' }])
  const edit = (keywords?: string[], name = tagged.name) =>
    editEntry(presets, shelf, 0, { name, folder: mainFolder, keywords }).presets[0]
  assert.deepEqual(edit(), tagged)
  assert.deepEqual(edit(['初夏', 'Film', 'film']), tagged)
  assert.deepEqual(edit(['#秋天', '秋天']), { ...base, keywords: ['秋天'] })
  assert.deepEqual(edit([]), { ...base, keywords: [] })
  assert.deepEqual(edit(undefined, '海边'), { ...base, name: '海边', keywords: tagged.keywords })
  assert.deepEqual(presets[0], tagged)
  assert.notEqual(presets[0].keywords, tagged.keywords)
})

test('关键词不改变人像分类，不进入分组、组合、强度、照片参数或撤销历史', () => {
  const skin = { ...tagged, values: { smooth: 32 } }
  assert.equal(kindOf(skin), 'portrait')
  assert.equal(partOf(skin, 'color'), undefined)
  assert.deepEqual(presetIncludes(skin), ['皮肤调整'])
  assert.deepEqual(selectPresetParts(tagged, presetIncludes(tagged)), base)
  const combined = stack({ preset: tagged, strength: 100 }, { preset: skin, strength: 50 })!
  assert.deepEqual(combined.values, { exposure: 0.2, smooth: 16 })
  for (const item of [combined, partOf(skin, 'portrait')!, scaledPreset(tagged, 100), scaledPreset(skin, 60)])
    assert.ok(!Object.hasOwn(item, 'keywords'))
  const source: Project = {
    id: 'p', name: '练习', current: '1',
    photos: [{ id: '1', name: 'a', edit: blank(), thumb: '', exported: false, width: 1, height: 1 }],
  }
  const library = { active: source.id, projects: [source], presets: [tagged] }
  const changed = prepareChange(source, library, '预设', (p) => ({ ...p, edit: copyValues(p.edit, tagged) }))!
  assert.equal(changed.action.after[0].edit.values.exposure, 0.2)
  assert.doesNotMatch(JSON.stringify(changed), /keywords|初夏|Film/)
})
