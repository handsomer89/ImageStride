import test from 'node:test'
import assert from 'node:assert/strict'
import { examples } from '../../src/features/generation/examples.ts'
import { generationLinks } from '../../src/features/generation/shortcuts.ts'
import { readWorkflow, saveWorkflow, startWorkflow, workflows } from '../../src/engine/generation/workflow.ts'
import {
  catalog,
  filterEntries,
  preferences,
  remember,
  removeEntry,
  tabs,
} from '../../src/features/generation/gallery.ts'
import { importedWorkflow, readLibrary, writeLibrary } from '../../src/features/generation/workflowLibrary.ts'

const initial = readLibrary(null)
const starters = catalog(initial)

test('所有、收藏、最近共用本地列表，六个初始工作流都有示例，专用工具独立启动', () => {
  assert.deepEqual(tabs, ['所有', '收藏', '最近'])
  assert.deepEqual(starters.map((row) => row.workflow), workflows)
  assert.equal(new Set(starters.map((row) => row.key)).size, 6)
  for (const row of starters) {
    assert.ok(row.example && examples.has(row.example.label), row.workflow.name)
    assert.ok(row.description)
  }
  const tools = Object.values(generationLinks).map(({ entry }) => startWorkflow(entry))
  assert.equal(new Set(tools.map((w) => w.name)).size, 14)
  for (const w of tools) {
    assert.ok(!starters.some((item) => item.workflow.name === w.name))
    assert.deepEqual(readWorkflow(saveWorkflow(w)), w)
  }
})

test('统一搜索同名导入、别名、多词和口令，文件不误用初始工作流的示例', () => {
  const code = 'IS2.W.window-light.1'
  const item = importedWorkflow(initial, { ...workflows[0], prompt: '自定义 50mm' }, code)
  const entries = catalog([item, ...initial])
  const prefs = preferences(null, entries)
  const search = (query: string) => filterEntries(entries, prefs, '所有', query)
  assert.deepEqual(search('').length, 7)
  assert.deepEqual(search('逆光 窗光').map((row) => row.key), ['自然光调整'])
  assert.deepEqual(search('换背景 抠图').map((row) => row.key), ['影棚布景'])
  assert.deepEqual(search('建筑修复'), [])
  assert.deepEqual(search('自然光').slice(0, 2).map((row) => row.key), ['自然光调整 (2)', '自然光调整'])
  const mine = search('自然光 ５０ＭＭ')
  assert.equal(mine.length, 1)
  assert.equal(mine[0].example, undefined)
  assert.deepEqual(search(code), mine)
  assert.equal(JSON.stringify(remember(prefs, mine[0].key)).includes('50mm'), false)
})

test('收藏和最近只保留库中有效条目，去重并保持最近十二项顺序', () => {
  const additional = Array.from({ length: 10 }, (_, i) => ({
    workflow: { ...workflows[0], name: '我的窗光 ' + i },
  }))
  const entries = catalog([...initial, ...additional])
  const key = entries.at(-1)!.key
  const old = preferences(
    { favorites: ['移除飞鸟', '擦除杂物', '自然光调整', '自然光调整', 1], recent: {} },
    entries,
  )
  assert.deepEqual(old, { favorites: ['自然光调整'], recent: [] })
  const next = remember(remember(old, key, true), key)
  assert.deepEqual(remember(remember(next, key, true), key, true), next)
  assert.deepEqual(preferences(next, starters), old)
  const recent = entries.reduce((p, row) => remember(p, row.key), next)
  assert.equal(recent.recent.length, 12)
  assert.deepEqual(filterEntries(entries, recent, '最近', ''), entries.slice(-12).reverse())
  assert.deepEqual(remember(recent, recent.recent[0]), recent)
})

test('删除任意本地工作流仅清理对应记录，保留同名副本和编辑中的对象，支持清空后重开', () => {
  const copy = importedWorkflow(initial, workflows[0], 'IS2.W.window-light.1')
  const items = [...initial, copy]
  const entries = catalog(items)
  const before = structuredClone(items)
  const keys = entries.map((row) => row.key)
  const prefs = { favorites: keys, recent: keys }
  for (const entry of entries) {
    const next = removeEntry(items, prefs, entry)
    const keep = keys.filter((key) => key !== entry.key)
    assert.deepEqual(next.prefs, { favorites: keep, recent: keep })
    assert.deepEqual(readLibrary(writeLibrary(next.items)).map((item) => item.workflow.name), keep)
    assert.throws(() => removeEntry(next.items, next.prefs, entry), /已不存在/)
  }
  assert.deepEqual(items, before)
  let current = { items, prefs }
  for (const entry of entries) current = removeEntry(current.items, current.prefs, entry)
  assert.deepEqual(current.prefs, { favorites: [], recent: [] })
  assert.deepEqual(readLibrary(writeLibrary(current.items)), [])
  for (const row of starters) {
    assert.deepEqual(startWorkflow({ mode: row.workflow.mode, initialTemplate: row.key }), row.workflow)
    const restored = importedWorkflow([], row.workflow, 'IS2.W.photo-edit.1')
    const result = catalog(readLibrary(writeLibrary([restored])))
    assert.equal(result[0].key, row.key)
    assert.equal(result[0].code, 'IS2.W.photo-edit.1')
    assert.equal(result[0].starter, undefined)
  }
})
