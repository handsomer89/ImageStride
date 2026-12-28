import assert from 'node:assert/strict'
import test from 'node:test'
import { changeLanguage } from '../../src/i18n/index.ts'
import { inspectionLabel, toolHistory, toolLabel, toolList } from '../../src/features/editor/toolLabels.ts'

test('历史记录 · 语言切换保留操作名、用户预设名和复数', (t) => {
  t.after(() => changeLanguage('zh-CN'))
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

test('编辑面板 · 复合部位、通道与分组标题按控件语义显示', (t) => {
  t.after(() => changeLanguage('zh-CN'))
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

test('高清预览 · 动态进度和检查错误跟随语言，错误中的用户图层名保持原样', (t) => {
  t.after(() => changeLanguage('zh-CN'))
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
