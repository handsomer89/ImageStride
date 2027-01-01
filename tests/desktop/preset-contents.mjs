// Independent local profile; only the built-in, synthetic summer portrait.
// node tests/desktop/preset-contents.mjs [path/to/ImageStride.exe]
import assert from 'node:assert/strict'
import { session, workspace, expect, offlineHub } from './session.mjs'
import { findPresets, inspectPreset } from './preset-steps.mjs'
import { importLooks, saveCurrentPreset, skinLook } from '../fixtures/portrait-look.mjs'

const ctx = await workspace('preset-contents', ['face', 'segment'])
const template = skinLook.name,
  sourceName = '我的同款人像'
const persisted = async (page) => page.evaluate(async () => (await window.imageStride.load()).presets)
await session(ctx, async ({ app, page, btn, panel, numeric, digest, screenshot }) => {
  await offlineHub(app)
  const before = await digest()
  const book = page.locator('.lb-book')
  const dialog = page.getByRole('dialog', { name: '预设效果', exact: true })
  const choice = (name) => dialog.getByRole('checkbox', { name, exact: true })
  const saved = () => expect(page.getByText('已保存到本机', { exact: true })).toBeVisible()
  const open = async () => {
    await inspectPreset(page, template)
    await expect(dialog).toBeVisible()
  }
  await panel('预设')
  await findPresets(book)
  const scopes = book.getByRole('group', { name: '快速筛选预设' })
  await btn('衣物', scopes).click()
  await expect(btn('合照自然精修', book)).toBeVisible()
  await expect(btn('晨雾白纱', book)).toHaveCount(0)
  await btn('全部', scopes).click()
  await importLooks(book, skinLook)
  await expect(btn(template, book)).toBeVisible()
  await open()
  assert.equal(await digest(), before, '筛选和明细均不应应用预设')
  for (const group of [
    '基础调色',
    '五官',
    '身形',
    '皮肤调整',
    '衣物',
    '调色细节',
    '液化保护',
    '光影',
    '智能选区',
  ]) {
    await expect(choice(group)).toBeChecked()
  }
  for (const text of ['瘦脸', '衣物去皱', '明度降噪', '混合祛瑕', '模型未就绪'])
    await expect(dialog).toContainText(text)
  await screenshot('all-effects')
  await btn('清空', dialog).click()
  await expect(btn('应用勾选效果', dialog)).toBeDisabled()
  await choice('基础调色').check()
  await expect(dialog.locator('.lb-dependency')).toHaveCount(0)
  await btn('应用勾选效果', dialog).click()
  await expect(dialog).toHaveCount(0)
  await expect.poll(digest).not.toBe(before)
  await saved()
  const changed = await page.evaluate(async () => {
    const lib = await window.imageStride.load()
    const active = lib.projects.find((p) => p.id === lib.active)
    return active.photos.find((p) => p.id === active.current).edit
  })
  assert.ok(changed.values.exposure && changed.softExposure)
  assert.ok(!changed.portrait && !changed.garment && !changed.develop)
  await page.keyboard.press('Control+z')
  await expect.poll(digest).toBe(before)
  await open()
  await btn('清空', dialog).click()
  for (const name of ['五官', '身形', '衣物']) await choice(name).check()
  await btn('另存预设', dialog).click()
  await expect(btn('全部', book.locator('.look-tab'))).toHaveAttribute('aria-pressed', 'true')
  await expect.poll(digest).toBe(before)
  await saved()
  const part = (await persisted(page)).find((p) => p.name !== template && p.portrait?.slimBody)
  assert.ok(part)
  assert.ok(part.garment.wrinkles && part.portrait.slimFace && part.portrait.slimBody)
  assert.deepEqual(part.values, {})
  assert.ok(!part.portrait.acne && !part.repair && !part.develop)
  await panel('调色')
  await numeric('曝光', 0.21)
  await panel('人像')
  await expect(page.locator('.pt-status')).toHaveAccessibleDescription(/1 张脸/)
  await btn('人物 1').click()
  await numeric('祛痘', 49)
  await numeric('细节匀色', 24)
  await saved()
  await panel('预设')
  await saveCurrentPreset(book)
  const form = page.getByRole('dialog', { name: '保存新预设' })
  await expect(form).toBeVisible()
  const who = btn('提取人物 1的调整', form)
  await expect(who).toBeVisible()
  await btn('共用参数', form).click()
  await expect(form.locator('.sy-summary')).not.toContainText('皮肤调整')
  await expect(form.locator('.sy-omissions')).toContainText('单人调整')
  await who.click()
  await expect(form.locator('.sy-summary')).toContainText('皮肤调整')
  await expect(form.getByRole('checkbox', { name: '祛痘', exact: true })).toBeChecked()
  await expect(form.getByRole('checkbox', { name: '细节匀色', exact: true })).toBeChecked()
  await btn('清空', form).click()
  await btn('整套已调', form).click()
  await form.getByLabel('预设名称').fill(sourceName)
  await screenshot('save-subject')
  await btn('保存', form).click()
  await saved()
  await expect(btn('全部', book.locator('.look-tab'))).toHaveAttribute('aria-pressed', 'true')
  await expect(btn(sourceName, book)).toBeVisible()
  const full = (await persisted(page)).find((p) => p.name === sourceName)
  assert.ok(full)
  assert.equal(full.name, sourceName)
  assert.equal(full.portrait.acne, 49)
  assert.equal(full.values.even, 24)
  assert.equal(full.values.exposure, 0.21)
  assert.doesNotMatch(
    JSON.stringify(full),
    /"(?:people|bodies|individuals|patches|image|map|landmarks|custom)":/,
  )
  await page.setViewportSize({ width: 1024, height: 668 })
  await btn('全部', book.locator('.look-tab')).click()
  await open()
  await expect(dialog).toBeVisible()
  for (const surface of [
    book,
    dialog,
    book.locator('.lb-tools'),
    book.locator('.lb-apply'),
    dialog.locator('.lb-contents-list'),
  ]) {
    assert.ok(await surface.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), '预设内容超出窄屏宽度')
  }
  await screenshot('compact')
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
})
await session(ctx, async ({ page, panel, btn }) => {
  const book = page.locator('.lb-book')
  await panel('预设')
  await btn('全部', book.locator('.look-tab')).click()
  await inspectPreset(page, sourceName)
  const details = page.getByRole('dialog', { name: '预设效果' })
  await expect(details).toContainText('祛痘 49')
  await expect(details).toContainText('细节匀色 +24')
  await expect(details).toContainText('曝光 +0.21')
  await page.keyboard.press('Escape')
  console.log('整套预设明细、按组应用与另存、单人提取、清空与恢复整套、撤销和重开通过')
})
