// Isolated demo. Browsing a workflow must not run diffusion or require a network connection.
import assert from 'node:assert/strict'
import previews from '../../src/assets/presetPreviews.json' with { type: 'json' }
import { saveWorkflow, startWorkflow } from '../../src/engine/generation/workflow.ts'
import { readLibrary, writeLibrary } from '../../src/features/generation/workflowLibrary.ts'
import { offlineHub, session, workspace, expect } from './session.mjs'

const ctx = await workspace('ai-gallery')
await session(ctx, async ({ app, page, btn, digest, screenshot }) => {
  await offlineHub(app)
  const before = await digest()
  const code = 'IS2.W.sky-test.2'
  const sky = startWorkflow({ mode: 'edit', initialTemplate: '晚霞天空' })
  const file = saveWorkflow(sky)
  const preview = { before: previews.before, after: Object.values(previews.after)[0] }
  // Seed a pre-existing inline preview. The next local mutation moves
  // artwork into the separate cache and leaves the recipe list compact.
  const saved = JSON.parse(writeLibrary([...readLibrary(null), { workflow: sky, code }]))
  saved.items.at(-1).preview = preview
  await page.evaluate((data) => {
    localStorage.setItem('imagestride-workflow-1', data)
    localStorage.setItem(
      'imagestride-workflow-library-1',
      JSON.stringify({ favorites: ['延展画面', '移除飞鸟'], recent: [] }),
    )
  }, JSON.stringify(saved))
  await btn('AI 生成', page.locator('.tools')).click()
  const flow = page.getByRole('dialog', { name: '生成工作流', exact: true })
  const picker = btn('选择工作流', flow)
  const gallery = flow.getByRole('dialog', { name: '工作流库', exact: true })
  const query = gallery.getByLabel('搜索工作流')
  const cards = gallery.locator('.gw-gallery-item')
  const close = btn('关闭工作流', flow)
  const fit = async () => {
    const problems = await flow.evaluate((dialog) => {
      const issues = []
      const safeY = Math.max(44, navigator.windowControlsOverlay?.getTitlebarAreaRect().height ?? 0)
      for (const item of dialog.querySelectorAll(
        '.gw-title, .gw-grid, .gw-modes, .gw-right>aside, .gw-gallery, .gw-gallery-list, .gw-gallery-detail, .gw-preview-tools',
      )) {
        if (item.scrollWidth > item.clientWidth + 1) issues.push(item.className)
      }
      for (const item of dialog.querySelectorAll(
        '.gw-close, .gw-template-button, .gw-actions > div > button',
      )) {
        const bounds = item.getBoundingClientRect()
        if (bounds.top < safeY || bounds.bottom > innerHeight || bounds.left < 0 || bounds.right > innerWidth)
          issues.push(item.className + ' clipped')
        if (!dialog.querySelector('.gw-gallery') || !item.closest('.gw-actions')) {
          const at = document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2)
          if (!item.contains(at)) issues.push(item.className + ' hidden')
        }
      }
      return issues
    })
    assert.deepEqual(problems, [])
  }
  await expect(flow.locator('.gw-title > strong')).toHaveText('AI 生成')
  await expect(picker.locator('.tool-example')).toBeVisible()
  await expect(flow.locator('.gw-frame')).toBeVisible()
  await expect(flow.locator('.gw-shelf > button')).toHaveText([
    '擦除杂物', '保存', '导入', '导出',
  ])
  await picker.click()
  await expect(gallery.getByRole('group', { name: '工作流列表' }).getByRole('button')).toHaveText([
    '所有', '收藏', '最近',
  ])
  await expect(cards).toHaveCount(7)
  await expect(cards.locator('.tool-example')).toHaveCount(6)
  await expect(gallery.locator('.gw-gallery-delete')).toHaveCount(7)
  await expect(gallery.locator('.gw-gallery-figure')).toContainText('处理前')
  await expect(gallery.locator('.gw-gallery-figure')).toContainText('处理后')
  assert.ok(
    await cards.locator('.tool-example > span').evaluateAll((samples) =>
      samples.every((item) => item.clientWidth > 0 && getComputedStyle(item).backgroundImage !== 'none'),
    ),
  )
  await btn('影棚布景', gallery).hover()
  await expect(gallery.locator('h3')).toHaveText('影棚布景')
  await fit()
  await screenshot('ai-templates')
  await btn('收藏', gallery).click()
  await expect(cards).toHaveCount(1)
  await expect(btn('延展画面', gallery)).toBeVisible()
  await btn('所有', gallery).click()
  await btn('收藏工作流「自然光调整」', gallery).click()
  await btn('收藏', gallery).click()
  await expect(cards).toHaveCount(2)
  await btn('所有', gallery).click()
  await query.fill('逆光 窗光')
  await expect(cards).toHaveCount(1)
  await query.press('Enter')
  await expect(gallery).toHaveCount(0)
  await expect(picker).toHaveText('自然光调整')
  await expect(btn('指令修图', flow)).toHaveAttribute('aria-pressed', 'true')
  await expect(flow.getByLabel('生成指令')).toHaveValue(/窗边/)
  const share = flow.getByRole('dialog', { name: '导出工作流', exact: true })
  await btn('导出', flow).click()
  await expect(share.getByLabel('共享口令')).toHaveValue('IS2.W.natural-light.1')
  await expect(btn('复制口令', share)).toBeVisible()
  await page.keyboard.press('Escape')
  await flow.getByLabel('生成指令').fill('我调整过的光线指令')
  await btn('导出', flow).click()
  await expect(share.getByLabel('共享口令')).toHaveCount(0)
  await expect(share).toContainText('已修改')
  await expect(btn('导出工作流文件', share)).toBeEnabled()
  await btn('关闭', share).click()
  await picker.click()
  await btn('查看「晚霞天空」共享口令', gallery).click()
  await expect(gallery.getByLabel('共享口令', { exact: true })).toHaveValue(code)
  await expect(btn('复制口令', gallery)).toBeVisible()
  await expect(gallery.locator('.gw-gallery-detail .lb-preview-pair img')).toHaveCount(2)
  await expect(cards.locator('.gw-preview img')).toHaveCount(2)
  const importer = page.getByRole('dialog', { name: '导入工作流', exact: true })
  await query.fill('IS2.W.other-test.1')
  await btn('预览工作流', gallery).click()
  await expect(importer.getByLabel('搜索共享库')).toHaveValue('IS2.W.other-test.1')
  await page.keyboard.press('Escape')
  await expect(importer).toHaveCount(0)
  await page.setViewportSize({ width: 1024, height: 650 })
  await fit()
  await screenshot('ai-compact')
  await picker.click()
  await fit()
  await query.fill('素材')
  await expect(btn('添加花饰', gallery)).toBeVisible()
  await screenshot('ai-compact-gallery')
  await query.fill('无法匹配的工作流')
  await expect(gallery.getByText('未找到相关工作流')).toBeVisible()
  await query.press('Escape')
  await expect(query).toHaveValue('')
  await query.press('ArrowDown')
  await expect(cards.first()).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(gallery).toHaveCount(0)
  await expect(picker).toBeFocused()
  await expect(picker).toHaveText('自然光调整')
  await btn('导入', flow).click()
  await expect(importer.getByText('工作流共享库', { exact: true })).toBeVisible()
  await expect(btn('从文件导入', importer)).toBeVisible()
  await importer.getByLabel('工作流文件').setInputFiles({
    name: 'sky.isflow',
    mimeType: 'application/octet-stream',
    buffer: Buffer.from(file),
  })
  await expect(importer).toHaveCount(0)
  await expect(picker).toHaveText('晚霞天空 (2)')
  await expect(flow.locator('.gw-import-notice')).toContainText('同名')
  await flow.getByLabel('生成指令').fill('保留我修改过的天空指令')
  await picker.click()
  await expect(cards).toHaveCount(8)
  await expect(btn('晚霞天空 (2)', gallery)).toContainText('无预览图')
  await btn('查看「晚霞天空」共享口令', gallery).click()
  await btn('晚霞天空 (2)', gallery).hover()
  await expect(gallery.getByLabel('共享口令', { exact: true })).toHaveValue(code)
  await fit()
  const confirm = gallery.getByRole('dialog', { name: '删除工作流', exact: true })
  await btn('删除工作流「晚霞天空」', gallery).click()
  await expect(btn('取消', confirm)).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(confirm).toHaveCount(0)
  await expect(cards).toHaveCount(8)
  await btn('收藏工作流「晚霞天空 (2)」', gallery).click()
  await btn('晚霞天空 (2)', gallery).press('Delete')
  await expect(confirm).toContainText('晚霞天空 (2)')
  await btn('确认删除', confirm).click()
  await expect(cards).toHaveCount(7)
  await expect(query).toBeFocused()
  await expect(btn('晚霞天空', gallery)).toBeVisible()
  await btn('删除工作流「自然光调整」', gallery).click()
  await btn('确认删除', confirm).click()
  await expect(cards).toHaveCount(6)
  for (const tab of ['最近', '收藏']) {
    await btn(tab, gallery).click()
    await expect(btn('晚霞天空 (2)', gallery)).toHaveCount(0)
    await expect(btn('自然光调整', gallery)).toHaveCount(0)
  }
  await btn('收起工作流库', gallery).click()
  await expect(picker).toHaveText('晚霞天空 (2)')
  await expect(flow.getByLabel('生成指令')).toHaveValue('保留我修改过的天空指令')
  await expect(flow.locator('.gw-job')).toHaveCount(0)
  await close.click()
  await expect(flow).toHaveCount(0)
  assert.equal(await digest(), before)
})

// Reopening the app must not restore a deleted initial entry. Its editing
// mode stays usable and does not put the entry back into the library.
await session(ctx, async ({ page, btn }) => {
  await btn('AI 生成', page.locator('.tools')).click()
  const flow = page.getByRole('dialog', { name: '生成工作流', exact: true })
  await btn('指令修图', flow).click()
  await expect(flow.getByLabel('生成指令')).toHaveValue(/窗边/)
  await btn('选择工作流', flow).click()
  const gallery = flow.locator('.gw-gallery')
  await expect(gallery.locator('.gw-gallery-item')).toHaveCount(6)
  await expect(btn('自然光调整', gallery)).toHaveCount(0)
  await expect(btn('晚霞天空 (2)', gallery)).toHaveCount(0)
  await expect(btn('晚霞天空', gallery)).toBeVisible()
  await expect(btn('晚霞天空', gallery).locator('.gw-preview img')).toHaveCount(2)
  await btn('收起工作流库', gallery).click()
  await btn('关闭工作流', flow).click()
  console.log('工作流列表、共享口令、离线导入、同名副本、删除和重启通过')
})
