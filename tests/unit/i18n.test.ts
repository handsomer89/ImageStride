import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import test, { afterEach } from 'node:test'
import { cameraTime, changeLanguage, languageOf, locale, translate } from '../../src/i18n/index.ts'
import { addEntries, emptyShelf, recommended, userItems } from '../../src/core/presets/library.ts'
import { templateFor } from '../../src/engine/generation/workflow.ts'
import { catalog, filterEntries } from '../../src/features/generation/gallery.ts'
import { readLibrary, writeLibrary } from '../../src/features/generation/workflowLibrary.ts'
import { folderTitle, matchingItems, presetTitle } from '../../src/features/presets/display.ts'
import { recipeDetails } from '../../src/features/presets/effectContents.ts'
import { recipeSummary, recipeWarnings } from '../../src/features/presets/feedback.ts'
import { JpegSizeError } from '../../src/features/export/jpegLimit.ts'
import { inspectionLabel, toolHistory, toolLabel, toolList } from '../../src/features/editor/toolLabels.ts'

afterEach(() => {
  changeLanguage('zh-CN')
})

test('默认简体中文，未知偏好与未翻译文案安全回退，用户内容不会二次插值', () => {
  assert.equal(locale(), 'zh-CN')
  for (const code of [undefined, '', 'en', '__proto__', 'zh-CN']) assert.equal(languageOf(code), 'zh-CN')
  assert.equal(languageOf('en-US'), 'en-US')
  assert.equal(translate('en-US', '未登记内容'), '未登记内容')
  assert.equal(translate('en-US', 'constructor'), 'constructor')
  const title = '设置 $& {0} {1:s} 🖼'
  assert.equal(
    translate('zh-CN', '从「{0}」移出 {1} 张照片？', title, 2),
    '从「' + title + '」移出 2 张照片？',
  )
  assert.equal(
    translate('en-US', '从「{0}」移出 {1} 张照片？', title, 2),
    'Remove 2 photos from “' + title + '”?',
  )
  assert.equal(translate('en-US', '打开项目「{0}」', '设置').includes('设置'), true)
  assert.equal(translate('en-US', '{0} 张', 1), '1 photo')
  assert.equal(translate('en-US', '{0} 张', 0), '0 photos')
  assert.equal(translate('en-US', '创建 {0} 张虚拟副本', 1), 'Create 1 virtual copy')
  assert.equal(translate('en-US', '创建 {0} 张虚拟副本', 12), 'Create 12 virtual copies')
})

test('语言目录不重复，英文模板只引用原文参数，复数后缀使用有效的数量', () => {
  const dir = new URL('../../src/i18n/en/', import.meta.url)
  const seen = new Map<string, string>()
  const params = (s: string) => Array.from(s.matchAll(/\{(\d+)\}/g), (match) => match[1]).sort()
  for (const file of readdirSync(dir).filter((file) => file.endsWith('.json'))) {
    const source = readFileSync(new URL(file, dir), 'utf8')
    const entries = Object.entries(JSON.parse(source) as Record<string, string>)
    assert.equal(entries.length, source.match(/^  "/gm)?.length, file)
    for (const [key, en] of entries) {
      assert.ok(!seen.has(key), file + ' / ' + seen.get(key) + ' · ' + key)
      seen.set(key, file)
      assert.ok(en.trim().length, key)
      assert.deepEqual(params(en), params(key), key)
      for (const [, index, suffix] of en.matchAll(/\{(\d+):(\w+)\}/g)) {
        assert.ok(params(key).includes(index), key)
        assert.ok(['s', 'es', 'ies'].includes(suffix), key)
      }
    }
  }
})

test('按英文区域显示拍摄时间并保留相机时钟值，不解析自定义元数据', () => {
  assert.match(cameraTime('2026-01-02 21:04:08'), /Jan 2, 2026.*9:04:08\s*PM/)
  assert.equal(cameraTime('2026-02-30 02:45:10'), '2026-02-30 02:45:10')
  assert.equal(cameraTime('拍摄时间'), '拍摄时间')
})

const han = /\p{Script=Han}/u

test('英文检索内置名称和效果，保留原始预设、同名自建条目及自定义分类', () => {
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

test('工作流的英文搜索和语言切换不改指令、名称或保存内容', () => {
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

test('按即时语言汇总批量跳过的效果、定位不足、回退和 JPEG 字节数', () => {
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

test('历史记录 · 语言切换保留操作名、用户预设名和复数', () => {
  const name = '曝光 · 左 + 亮度$&{0}」「预设'
  const titles = [
    '创建 1 张虚拟副本',
    '创建 2 张虚拟副本',
    '粘贴效果到 1 张',
    '批量同步 3 张',
    '应用「' + name + '」',
    '批量应用「' + name + '」',
  ]
  changeLanguage('zh-CN')
  assert.deepEqual(titles.map(toolHistory), titles)
  changeLanguage('en-US')
  assert.equal(toolHistory('设置色标 · 2 张'), 'Set color label · 2 photos')
  assert.deepEqual(titles.map(toolHistory), [
    'Create 1 virtual copy',
    'Create 2 virtual copies',
    'Paste edits onto 1 photo',
    'Sync 3 photos',
    'Apply “' + name + '”',
    'Batch apply “' + name + '”',
  ])
  changeLanguage('zh-CN')
  assert.deepEqual(titles.map(toolHistory), titles)
})

test('编辑面板 · 复合部位、通道与分组标题按控件语义显示', () => {
  const names = ['眼睛 · 左', '皮肤 + 头发', '匀肤 · 肌理 70']
  assert.equal(toolList(names), names.join('、'))
  changeLanguage('en-US')
  assert.equal(toolLabel('祛除瑕疵 · 混合'), 'Blemish Removal · Hybrid')
  assert.equal(toolList(names), 'Eyes · Left, Skin + Hair, Even Skin Tone · Texture 70')
  assert.equal(toolHistory('重置RGB色阶'), 'Reset RGB levels')
  assert.equal(toolHistory('阴影分级色相'), 'Color grading · Shadows · Hue')
  assert.equal(toolHistory('调整水平 (%)'), 'Adjust Horizontal (%)')
  assert.equal(toolHistory('可选颜色 红色 黄色'), 'Selective color · Red · Yellow')
  assert.equal(toolHistory('后调色曝光'), 'Finishing · Exposure')
  assert.equal(toolHistory('从空白涂抹皮肤 + 头发'), 'Paint Skin + Hair from scratch')
  assert.equal(toolHistory('ASCII ' + '$&{}'), 'ASCII $&{}')
})

test('高清预览 · 动态进度和检查错误跟随语言，错误中的用户图层名保持原样', () => {
  const name = '原尺寸 · 曝光 + 对比「设置」$&{0}'
  const message = '原片检查失败 · 无法读取高清图层「' + name + '」，请恢复该图层或隐藏后重试。'
  changeLanguage('en-US')
  assert.equal(inspectionLabel('正在原尺寸降噪 · 42%'), 'Denoising at full resolution · 42%')
  assert.equal(
    inspectionLabel(message),
    'Original inspection failed · Couldn’t read full-resolution layer “' + name + '”. Restore or hide the layer and try again.',
  )
  assert.equal(inspectionLabel('无法读取原图 · 原片尺寸已变化'),
    'Couldn’t read the original · The original image dimensions have changed')
  changeLanguage('zh-CN')
  assert.equal(inspectionLabel(message), message)
})
