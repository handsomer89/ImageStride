// node tests/desktop/preset-groups.mjs [path/to/ImageStride.exe]
// Built-in practice portrait in a disposable catalog, offline models only.
import assert from 'node:assert/strict'
import { expect, session, workspace } from './session.mjs'
import { inspectPreset } from './preset-steps.mjs'
import { saveCurrentPreset } from '../fixtures/portrait-look.mjs'

const ctx = await workspace('preset-groups', ['face', 'segment'])
const name = '单边与多层'
await session(ctx, async ({ page, btn, panel, numeric, screenshot }) => {
  const form = page.getByRole('dialog', { name: '保存新预设' })
  const book = page.locator('.lb-book')
  const local = page.locator('.ai-regions')
  const box = (label, scope = form) => scope.getByRole('checkbox', { name: label, exact: true })
  const saved = async () => {
    await expect(page.getByText('已保存到本机', { exact: true })).toBeAttached()
    return page.evaluate(async () => (await window.imageStride.load()).presets)
  }
  const noOverflow = async (surface) =>
    assert.ok(
      await surface.evaluate((node) =>
        [
          node,
          ...node.querySelectorAll('.sy-content,.sy-table,.sy-choice,.preset-regions,.lb-contents-list'),
        ].every((el) => el.scrollWidth <= el.clientWidth + 1),
      ),
      '预设选项横向溢出',
    )
  await panel('人像')
  await expect(page.locator('.pt-status')).toHaveAccessibleDescription(/1 张脸/)
  await numeric('祛痘', 33)
  await numeric('淡化黑眼圈', 16)
  await btn('面部重塑').click()
  await numeric('瘦脸', 23)
  await numeric('眼睛大小', 11)
  await numeric('额头高度', 9)
  await numeric('瘦鼻翼', 14)
  await numeric('微笑', 18)
  await panel('局部')
  await btn('识别人物与背景', local).click()
  await btn('头发', local).click()
  await numeric('选区曝光', 0.7)
  await btn('新建蒙版', local).click()
  await btn('衣服', local).click()
  await numeric('选区色温', -20)
  await btn('切换蒙版 2', local).click()
  await btn('新建蒙版', local).click()
  await btn('头发', local).click()
  await numeric('选区色温', -11)
  await btn('新建蒙版', local).click()
  await btn('身体皮肤', local).click()
  await numeric('选区饱和度', -3)
  await panel('预设')
  await saveCurrentPreset(book)
  await form.getByLabel('预设名称').fill(name)
  for (const label of [
    '瑕疵',
    '面部重塑',
    '表情',
    '眼睛',
    '智能选区',
    '第 1 层 头发',
    '第 3 层 头发',
    '第 4 层 身体皮肤',
  ])
    await expect(box(label)).toBeChecked()
  await expect(box('第 2 层 衣服')).toHaveCount(0)
  await box('表情').uncheck()
  await expect(box('微笑')).not.toBeChecked()
  await box('第 1 层 头发').uncheck()
  await expect(box('智能选区')).toHaveJSProperty('indeterminate', true)
  await btn('清空', form).click()
  await expect(btn('保存', form)).toBeDisabled()
  await expect(box('第 3 层 头发')).not.toBeChecked()
  await btn('整套已调', form).click()
  await expect(box('智能选区')).toBeChecked()
  await expect(box('微笑')).toBeChecked()
  await btn('展开面部重塑', form).click()
  await expect(box('额头高度 · 右')).toBeChecked()
  await box('额头高度 · 右').uncheck()
  await expect(box('面部重塑')).toHaveJSProperty('indeterminate', true)
  await btn('收起面部重塑', form).click()
  await box('第 3 层 头发').uncheck()
  await btn('收起智能选区', form).click()
  await btn('展开智能选区', form).click()
  await expect(box('第 3 层 头发')).not.toBeChecked()
  await page.setViewportSize({ width: 1024, height: 668 })
  await noOverflow(form)
  await screenshot('save-individual-layers')
  await btn('保存', form).click()
  await expect(btn(name, book)).toBeVisible()
  const [first] = await saved()
  assert.equal(first.name, name)
  assert.equal(first.independentSides, true)
  assert.equal(first.portrait.forehead, 9)
  assert.equal(first.portrait.foreheadRight, undefined)
  assert.equal(first.portrait.smile, 18)
  assert.deepEqual(
    first.semantic.map((layer) => layer.bits),
    [2, 4],
  )
  assert.equal(first.semantic[0].exposure, 0.7)
  assert.equal(first.semantic[1].saturation, -3)
  assert.doesNotMatch(JSON.stringify(first), /"(?:map|custom|patches|landmarks|payload)":/)

  await inspectPreset(page, name)
  const details = page.getByRole('dialog', { name: '预设效果', exact: true })
  const policy = details.locator('.lb-region-policy')
  await expect(policy).toContainText('整组替换智能选区')
  await box('第 1 层 头发', details).uncheck()
  await expect(policy).toContainText('叠加所选 1 层')
  await expect(policy).toContainText('每张最多 8 层')
  await expect(box('智能选区', details)).toHaveJSProperty('indeterminate', true)
  await box('第 2 层 身体皮肤', details).uncheck()
  await expect(box('智能选区', details)).not.toBeChecked()
  await expect(policy).toHaveCount(0)
  await box('第 2 层 身体皮肤', details).check()
  await noOverflow(details)
  await btn('另存预设', details).click()
  await expect(details).toHaveCount(0)
  const [part, unchanged] = await saved()
  assert.deepEqual(
    part.semantic.map((layer) => layer.bits),
    [4],
  )
  assert.deepEqual(unchanged, first)
  assert.equal('append' in part, false)

  // A partial application adds the selected layer without replacing the
  // original four or permanently changing the saved preset.
  await inspectPreset(page, name)
  await btn('清空', details).click()
  await box('第 2 层 身体皮肤', details).check()
  await expect(policy).toContainText('当前还可新增 4 层')
  await btn('应用勾选效果', details).click()
  await expect(details).toHaveCount(0)
  // In this narrow layout switching to Local hides the shelf automatically.
  // It must not cancel the in-flight addition of the fifth layer.
  await panel('局部')
  await expect(page.locator('[data-look-pending]')).toHaveCount(0)
  await expect(local.locator('.mask-list > div')).toHaveCount(5)
  await page.keyboard.press('Control+z')
  await expect(local.locator('.mask-list > div')).toHaveCount(4)
  await panel('预设')

  // Sync presents the original four source layers, including the hidden one.
  await page.setViewportSize({ width: 1440, height: 900 })
  await btn('IMG_3025.JPG').click({ modifiers: ['Control'] })
  await btn('批量同步设置').click()
  const sync = page.getByRole('dialog', { name: '批量同步设置' })
  await btn('清空', sync).click()
  await btn('展开智能选区', sync).click()
  await box('第 3 层 头发', sync).check()
  await sync.getByLabel('智能选区合并方式').selectOption('add')
  await btn('同步至 1 张', sync).click()
  await expect(page.locator('.blocker')).toBeHidden()
  await btn('IMG_3025.JPG').click()
  await panel('局部')
  await expect(local.locator('.mask-list > div')).toHaveCount(1)
  await expect(page.getByRole('slider', { name: '选区色温', exact: true })).toHaveValue('-11')
  console.log('按组收折、左右单选、智能选区整套和分层保存、清空还原、另存、同步通过')
})
