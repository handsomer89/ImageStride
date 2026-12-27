// Built-in photo only. The editor and global search should reach the same
// workflows without committing edits or launching local diffusion.
import assert from 'node:assert/strict'
import { session, workspace, expect } from './session.mjs'
import { pickTemplate } from './template-picker.mjs'

const ctx = await workspace('creative-tools')
await session(ctx, async ({ page, btn, digest, screenshot }) => {
  const baseline = await digest()
  const tools = page.locator('.tools')
  const rail = page.locator('.panel-rail')
  const flow = page.getByRole('dialog', { name: '生成工作流', exact: true })
  const picker = btn('选择工作流', flow)
  const gallery = flow.getByRole('dialog', { name: '工作流库' })
  const search = page.getByRole('dialog', { name: '搜索照片和功能' })
  const shortcut = async (term, title) => {
    await page.keyboard.press('Control+f')
    await search.getByRole('searchbox').fill(term)
    await search.getByText(title, { exact: true }).click()
    await expect(search).toHaveCount(0)
  }
  const verify = async (name, task) => {
    await expect(picker).toHaveText(name)
    await expect(btn(task, flow)).toHaveAttribute('aria-pressed', 'true')
    await expect(flow.locator('.gw-job')).toHaveCount(0)
    await expect(flow.getByLabel('生成指令')).not.toHaveValue('')
  }
  const close = async () => {
    await btn('关闭工作流', flow).click()
    await expect(flow).toHaveCount(0)
    assert.equal(await digest(), baseline)
  }
  await expect(page.locator('.top-tabs, .creative-switch, .ct-library')).toHaveCount(0)
  await expect(btn('预设', rail)).toHaveCount(0)
  await btn('AI 生成', tools).click()
  await verify('擦除杂物', '消除杂物')
  await btn('局部替换', flow).click()
  await verify('手持物替换', '局部替换')
  await screenshot('replace')
  await btn('修复破损', flow).click()
  await verify('建筑修复', '修复破损')
  for (const [name, task] of [
    ['局部替换', '局部替换'],
    ['添加花饰', '添加物件'],
    ['延展画面', '创意扩图'],
    ['自然光调整', '指令修图'],
  ]) {
    await pickTemplate(flow, name)
    await verify(name, task)
  }
  await close()

  // A saved favorite or recent item belongs to the template library, never
  // the photo. Reopen from a search alias after leaving the AI dialog.
  await shortcut('AI生成', 'AI 生成')
  await picker.click()
  await btn('最近', gallery).click()
  await expect(gallery.locator('.gw-gallery-item').first()).toHaveAttribute('aria-label', '自然光调整')
  await btn('收藏工作流「延展画面」', gallery).click()
  await btn('收藏', gallery).click()
  await expect(gallery.locator('.gw-gallery-item')).toHaveCount(1)
  await screenshot('template-favorites')
  await btn('延展画面', gallery).click()
  await verify('延展画面', '创意扩图')
  await close()
  await expect(page.locator('.fs-favorite[aria-pressed=true]')).toHaveCount(0)

  for (const [term, title, preset, task] of [
    ['换花', '局部替换', '手持物替换', '局部替换'],
    ['移除路人', '生成式消除', '擦除杂物', '消除杂物'],
    ['移除飞鸟', '移除飞鸟', '移除飞鸟', '消除杂物'],
    ['墙面修复', '建筑修复', '建筑修复', '修复破损'],
    ['道具修复', '道具修复', '道具修复', '修复破损'],
    ['鞋子祛污', '鞋面去污', '鞋面去污', '修复破损'],
    ['熨平', 'AI 衣物去皱', '衣物去褶皱', '指令修图'],
    ['晚霞天空', '晚霞天空', '晚霞天空', '指令修图'],
  ]) {
    await shortcut(term, title)
    await verify(preset, task)
    await close()
  }

  // Former non-generative shortcuts open the matching editor panel directly.
  await shortcut('本地换色', '衣物')
  await expect(page.locator('.garment-panel')).toBeVisible()
  await shortcut('AI背景', '更换背景')
  await expect(btn('更换背景', flow.locator('.gw-modes'))).toHaveAttribute('aria-pressed', 'true')
  await expect(flow.locator('.gw-job')).toHaveCount(0)
  await close()
  await shortcut('超分辨率', '调色')
  await expect(btn('超清放大')).toHaveAttribute('aria-expanded', 'true')
  await expect(btn('经典放大')).toBeVisible()
  await shortcut('颜色降噪', '调色')
  await expect(page.locator('.ac-noise')).toBeVisible()
  await shortcut('图层属性', '图层')
  await expect(btn('添加文字', page.locator('.cr-layers'))).toBeVisible()
  await shortcut('一键出片', '预设')
  await expect(page.locator('.lb-book')).toBeVisible()
  await expect(page.locator('.lb-batch-scope')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(page.locator('.lb-book')).toHaveCount(0)
  await expect(btn('图层', rail)).toHaveAttribute('aria-current', 'page')
  await expect(flow).toHaveCount(0)
  assert.equal(await digest(), baseline)

  // Changing photos must not change the lighting references. Test the
  // rendered examples including their image data, not just the label text.
  await btn('光影', rail).click()
  const grid = page.locator('.il-templates')
  const examples = grid.locator('.il-example > span')
  const snapshot = async (count) => {
    await expect(examples).toHaveCount(count)
    const settings = await examples.evaluateAll((tiles) =>
      tiles.map((tile) => {
        const css = getComputedStyle(tile)
        return [css.backgroundPosition, css.backgroundImage.startsWith('url("data:image/webp;base64,')]
      }),
    )
    assert.equal(new Set(settings.map(([position]) => position)).size, count)
    assert.ok(settings.every(([, loaded]) => loaded))
    await page.mouse.move(0, 0)
    return grid.screenshot({ animations: 'disabled', scale: 'css' })
  }
  const single = await snapshot(8)
  await screenshot('single-lights')
  await btn('棚拍布光').click()
  const studio = await snapshot(4)
  await screenshot('studio-lights')
  await btn('IMG_3024.JPG', page.locator('.fs-root')).click()
  await expect(page.locator('.isv-meta')).toContainText('IMG_3024.JPG')
  await expect.poll(digest).not.toBe(baseline)
  await btn('单灯').click()
  assert.ok(single.equals(await snapshot(8)))
  await btn('棚拍布光').click()
  assert.ok(studio.equals(await snapshot(4)))
  const beforeLight = await digest()
  await btn('冷暖双灯', grid).click()
  await expect.poll(digest).not.toBe(beforeLight)
  await page.keyboard.press('Control+z')
  await expect.poll(digest).toBe(beforeLight)
  console.log('AI 生成、模板最近与收藏、搜索直达、原有工具入口和无修改退出通过')
})
