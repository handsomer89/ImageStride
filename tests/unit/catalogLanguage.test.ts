import assert from 'node:assert/strict'
import test from 'node:test'
import { changeLanguage } from '../../src/i18n/index.ts'
import { addEntries, emptyShelf, recommended, userItems } from '../../src/core/presets/library.ts'
import { templateFor } from '../../src/engine/generation/workflow.ts'
import { catalog, filterEntries } from '../../src/features/generation/gallery.ts'
import { readLibrary, writeLibrary } from '../../src/features/generation/workflowLibrary.ts'
import { folderTitle, matchingItems, presetTitle } from '../../src/features/presets/display.ts'
import { recipeDetails } from '../../src/features/presets/effectContents.ts'
import { recipeSummary, recipeWarnings } from '../../src/features/presets/feedback.ts'
import { JpegSizeError } from '../../src/features/export/jpegLimit.ts'

const han = /\p{Script=Han}/u

test('英文检索内置名称和效果，保留原始预设、同名自建条目及自定义分类', (t) => {
  t.after(() => changeLanguage('zh-CN'))
  const starter = recommended.find((item) => item.preset.name === '落日余温')!
  const custom = { name: '落日余温', values: { exposure: 0.1 }, keywords: ['重新检测'] }
  const { presets, shelf } = addEntries([], emptyShelf(), [{ preset: custom, folder: '自动' }])
  const contents = JSON.stringify({ presets, shelf })
  const personal = userItems(presets, shelf)
  const items = [starter, ...personal]
  changeLanguage('en-US')
  assert.equal(presetTitle(starter.preset), 'Sunset Glow')
  assert.equal(presetTitle(personal[0].preset), '落日余温')
  assert.equal(folderTitle(personal[0].folder, items), '自动')
  assert.deepEqual(matchingItems('mine', items, shelf, 'all', 'sunset glow'), [starter])
  assert.deepEqual(matchingItems('mine', items, shelf, 'all', '重新检测 exposure'), personal)
  for (const { preset } of recommended) {
    assert.doesNotMatch(presetTitle(preset), han)
    for (const part of recipeDetails(preset)) assert.doesNotMatch(part.contents.join(' '), han)
  }
  changeLanguage('zh-CN')
  assert.equal(presetTitle(starter.preset), '落日余温')
  assert.equal(JSON.stringify({ presets, shelf }), contents)
})

test('工作流的英文搜索和语言切换不改指令、名称或保存内容', (t) => {
  t.after(() => changeLanguage('zh-CN'))
  const original = templateFor('draw')
  const workflow = { ...original, name: '重新检测', prompt: '局部替换 $& {0}' }
  const saved = writeLibrary([...readLibrary(null), { workflow }])
  const entries = catalog(readLibrary(saved))
  const prefs = { favorites: [], recent: [] }
  changeLanguage('en-US')
  const [builtIn] = filterEntries(entries, prefs, '所有', 'generate backdrop')
  assert.equal(builtIn.starter, 'draw')
  assert.equal(builtIn.workflow.prompt, original.prompt)
  const [personal] = filterEntries(entries, prefs, '所有', '重新检测')
  assert.equal(personal.workflow.name, workflow.name)
  assert.equal(personal.workflow.prompt, workflow.prompt)
  changeLanguage('zh-CN')
  assert.equal(writeLibrary(entries), saved)
})

test('按即时语言汇总批量跳过的效果、定位不足、回退和 JPEG 字节数', (t) => {
  t.after(() => changeLanguage('zh-CN'))
  const skipped = '右臂定位不足，已跳过'
  const issues = [
    new Set([skipped, '部分人物右眼定位不足，仅调整可用部位']),
    new Set([skipped]),
  ]
  changeLanguage('en-US')
  assert.match(recipeSummary(1, [new Set()]), /1 photo\b/)
  const summary = recipeSummary(2, issues)
  assert.doesNotMatch(summary, han)
  assert.match(summary, /2 photos/)
  assert.match(summary, /Right arm/)
  assert.match(summary, /Right eye.+\(1 photo\)/)
  assert.doesNotMatch(recipeWarnings([
    '背景改用智能选区',
    '液化保护改用精细抠图',
    '智能选区最多 8 层，已跳过末尾 2 层',
    '非 RAW 照片，已跳过解码降噪',
  ]), han)
  const limit = { value: 1, unit: 'KiB' } as const
  assert.match(new JpegSizeError(2560, limit).message, /2,560 bytes/)
  changeLanguage('zh-CN')
  assert.equal(recipeSummary(1, [new Set([skipped])]), skipped + ' · 其余可用调整已应用')
  assert.match(new JpegSizeError(2560, limit).message, /2,560 字节/)
})
