// Use the demo, no downloads or generation. Check both ways into the same edits.
import { session, workspace, expect } from './session.mjs'
import assert from 'node:assert/strict'

const ctx = await workspace('creative-tools')
await session(ctx, async ({ page, btn, digest, screenshot }) => {
  const section = page.getByRole('region', { name: '创意工具' })
  const find = section.getByLabel('搜索创意工具')
  const go = async () => {
    await btn('创意', page.locator('.top-tabs')).click()
    await expect(section).toBeVisible()
    await expect(btn('AI 工具', page.locator('.creative-switch'))).toHaveClass(/active/)
  }
  const checkFit = async () => {
    const bad = await section.evaluate((n) =>
      [n, ...n.querySelectorAll('.ct-filter,.ct-grid,.ct-tool,.ct-tool span')]
        .filter((el) => el.scrollWidth > el.clientWidth + 1)
        .map((el) => el.textContent?.slice(0, 16)),
    )
    assert.deepEqual(bad, [])
  }
  const baseline = await digest()
  await go()
  const tools = section.locator('.ct-tool')
  await expect(tools).toHaveCount(30)
  await checkFit()
  await screenshot('creative')
  const dialog = page.getByRole('dialog', { name: '生成工作流' })
  const verify = async (name, task) => {
    await expect(dialog).toBeVisible()
    await expect(dialog.getByLabel('选择生成模板').locator('option:checked')).toHaveText(name)
    if (task) await expect(btn(task, dialog)).toHaveAttribute('aria-pressed', 'true')
    await expect(dialog.locator('.gw-job')).toHaveCount(0)
    await expect(dialog.getByLabel('生成指令')).not.toHaveValue('')
    if (name === '手持物替换') await screenshot('replace')
    await btn('关闭工作流', dialog).click()
    await expect(dialog).toHaveCount(0)
  }
  await page.setViewportSize({ width: 1024, height: 668 })
  await checkFit()
  await screenshot('compact')
  for (const [sectionName, items] of [
    [
      '消除',
      [
        ['局部替换', '手持物替换', '局部替换'],
        ['移除飞鸟', '移除飞鸟', '消除杂物'],
        ['生成式消除', '擦除杂物', '消除杂物'],
      ],
    ],
    [
      '修复',
      [
        ['建筑修复', '建筑修复', '修复破损'],
        ['道具修复', '道具修复', '修复破损'],
        ['老照片修复', '老照片修复', '指令修图'],
        ['去摩尔纹', '去摩尔纹', '修复破损'],
        ['补草地', '补草地', '修复破损'],
        ['沙滩清理', '沙滩清理', '消除杂物'],
      ],
    ],
    [
      '衣物',
      [
        ['鞋面去污', '鞋面去污', '修复破损'],
        ['裙摆平整', '裙摆平整', '修复破损'],
        ['AI 衣物去皱', '衣物去褶皱', '指令修图'],
        ['服装换色', '服装换色', '指令修图'],
      ],
    ],
    ['场景', [['晚霞天空', '晚霞天空', '指令修图']]],
  ]) {
    await btn(sectionName, section).click()
    await expect(btn(sectionName, section)).toHaveAttribute('aria-pressed', 'true')
    await screenshot('section-' + sectionName)
    for (const [tool, label, task] of items) {
      await btn(tool, section).click()
      await verify(label, task)
      await expect(section).toBeVisible()
      assert.equal(await digest(), baseline)
    }
  }
  await find.fill('超清')
  await expect(section.getByText('未找到相关工具')).toHaveCount(0)
  await expect(section.getByText('超清放大', { exact: true })).toBeVisible()
  await find.fill('无匹配工具xyz')
  await expect(section.getByText('未找到相关工具')).toBeVisible()
  await find.press('Escape')
  await expect(find).toHaveValue('')
  await find.fill('墙面 裂缝')
  await expect(tools).toHaveCount(1)
  await find.press('Enter')
  await verify('建筑修复', '修复破损')
  await page.setViewportSize({ width: 1440, height: 900 })
  await btn('衣物', section).click()
  await btn('本地换色', section).click()
  await expect(page.locator('.garment-panel')).toBeVisible()
  await expect(page.locator('.gg-dialog')).toHaveCount(0)
  await go()
  await btn('人像', section).click()
  await btn('细节降噪', section).click()
  await expect(page.locator('.ac-noise')).toBeVisible()
  await go()
  await btn('人像', section).click()
  await btn('一键出片', section).click()
  await expect(page.locator('.lb-book')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.locator('.lb-book')).toHaveCount(0)
  await page.keyboard.press('Control+f')
  const quick = page.locator('.find-tools')
  await quick.locator('input').fill('鞋子祛污')
  await quick.getByText('鞋面去污', { exact: true }).click()
  await verify('鞋面去污', '修复破损')
  assert.equal(await digest(), baseline)
  console.log('创意分类、搜索、多种局部与衣物工作流、全局搜索、窄屏和无修改退出通过')
})
