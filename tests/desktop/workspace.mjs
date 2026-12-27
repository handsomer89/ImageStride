// Windows integration with a disposable copy of the built-in album.
// Pass case names after the executable to verify only the affected paths.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { writeFile } from 'node:fs/promises'
import { session, workspace, expect } from './session.mjs'

const ctx = await workspace('workspace')
const cases = ['tools', 'dock', 'film', 'order', 'presets', 'small', 'unified', 'profiles']
const requested = process.argv.slice(3)
assert.ok(requested.every((name) => cases.includes(name)))
// The restart check below needs the layout saved by profiles to be the last
// active one, even if the CLI listed other cases after it.
const run = cases.filter((name) => !requested.length || requested.includes(name))
const failures = []
await session(ctx, async ({ page, btn, canvas, panel, screenshot, digest }) => {
  await page.context().setOffline(true)
  page.setDefaultTimeout(5600)
  const q = (s) => page.locator(s)
  const todo = async (n) => {
    console.log('▶', n)
    await page.mouse.move(0, 0)
  }
  const trigger = btn('工作区布局')
  const popup = q('dialog.ws-menu')
  const toolbox = q('.tools.ws-toolbox')
  const inspector = q('.ws-panel')
  const strip = q('.fs-root')
  const box = async (locator) => {
    const r = await locator.boundingBox()
    assert.ok(r)
    return { ...r, width: Math.round(r.width), height: Math.round(r.height) }
  }
  const center = async (locator) => {
    const r = await box(locator)
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 }
  }
  const record = async (name) => {
    await page.screenshot({ path: join(ctx.work, name + '.png'), animations: 'disabled', scale: 'css' })
  }
  const open = async () => {
    await trigger.click()
    await expect(popup).toBeVisible()
  }
  const close = async () => {
    await btn('关闭布局', popup).click()
    await expect(popup).toHaveCount(0)
  }
  const place = async (part, side) => btn(side, popup.locator('[data-for="' + part + '"]')).click()
  const layout = async (title) => {
    await open()
    await btn(title, popup).click()
    await close()
  }
  const key = async (k) => page.keyboard.press(k)
  const stage = q('.work>.stage')
  const first = await digest()
  const grid = q('.work.ws-grid')
  const order = () => q('.panel-rail [data-panel]').evaluateAll((els) => els.map((e) => e.dataset.panel))
  const drag = async (from, to, cancel = false, preview) => {
    const start = await center(from)
    await page.mouse.move(start.x, start.y)
    await page.mouse.down()
    try {
      await page.mouse.move(to.x, to.y, { steps: 6 })
      if (preview) await preview()
      if (cancel) await key('Escape')
    } finally {
      await page.mouse.up()
    }
  }
  const change = async (n, dx, dy, cancel = false) => {
    const bar = page.getByRole('separator', { name: n })
    const { x, y } = await center(bar)
    await drag(bar, { x: x + dx, y: y + dy }, cancel)
    await expect(grid).toHaveAttribute('data-resizing', 'false')
  }
  const dimensions = async () =>
    page.evaluate(() => {
      const size = (s) => {
        const el = document.querySelector(s)
        if (!el) return null
        const { width: w, height: h, x, y } = el.getBoundingClientRect()
        return [x, y, w, h].map(Math.round)
      }
      return {
        stage: size('.work>.stage'),
        photo: size('.isv-photo'),
        tools: size('.tools'),
        film: size('.film'),
        panel: size('.ws-panel'),
      }
    })
  const samples = {}
  const noOverlap = async () => {
    const errors = await page.evaluate(() => {
      const issues = []
      const get = (sel) => document.querySelector(sel)
      const rect = (el) => el.getBoundingClientRect()
      for (const sel of [
        '.head-left',
        '.head-right',
        '.topbar',
        '.tools',
        '.fs-dock-heading',
        '.fs-controls',
        '.panel-rail',
        '.ws-panel>.inspector',
        '.ws-dock-bar',
        '.lb-tools .panel-title',
        '.lb-batch-scope',
        '.sync-bar',
      ]) {
        const el = get(sel)
        if (el && el.clientWidth && el.scrollWidth > el.clientWidth + 2)
          issues.push(sel + ' overflows ' + (el.scrollWidth - el.clientWidth))
      }
      for (const sel of ['.ws-panel', '.tools', '.film', '.stage']) {
        const r = get(sel) && rect(get(sel))
        if (r && (r.left < -0.5 || r.right > innerWidth + 0.5 || r.bottom > innerHeight + 0.5))
          issues.push(sel + ' outside')
      }
      const left = rect(get('.head-left'))
      const right = rect(get('.head-right'))
      if (left.right > right.x + 1 || right.right > innerWidth - 135) issues.push('title buttons overlap')
      const tool = get('.tools')
      if (tool)
        for (const el of tool.querySelectorAll('.tb-key')) {
          const a = rect(el),
            b = rect(tool)
          if (
            a.width < 18 ||
            a.height < 18 ||
            a.top < b.top - 1 ||
            a.bottom > b.bottom + 1 ||
            a.right > b.right + 1 ||
            a.left < b.left - 1
          )
            issues.push('tool ' + el.dataset.action + ' outside ' + [a.width, a.height])
        }
      return issues
    })
    assert.deepEqual(errors, [])
  }
  const single = async (name) => {
    await todo(name)
    if (name === 'tools') {
      await expect(toolbox).toHaveAttribute('data-side', 'left')
      await expect(toolbox.locator('.tb-key')).toHaveCount(15)
      await expect(toolbox.locator('[data-action=fill]')).toHaveCSS('background-color', 'rgb(203, 62, 69)')
      assert.equal((await box(toolbox)).width, 48)
      samples.standard = await dimensions()
      await noOverlap()
      await screenshot('standard')
      await btn('参考线', toolbox).click()
      await expect(btn('参考线', toolbox)).toHaveAttribute('aria-pressed', 'true')
      await btn('参考线', toolbox).click()
      await btn('裁剪', toolbox).hover()
      await expect(q('.tb-hint')).toHaveText(/^裁剪\s*C$/)
      await expect(q('.tb-hint kbd')).toHaveText('C')
      await btn('液化', toolbox).hover()
      await expect(q('.tb-hint')).toHaveText('液化')
      await btn('显示工具名称').click()
      await expect(toolbox).toHaveAttribute('data-labels', 'true')
      assert.equal((await box(toolbox)).width, 72)
      await key('Control+Shift+l')
      await expect(popup).toBeVisible()
      await expect(popup).not.toContainText('拖动手柄停靠')
      await record('layout')
      await btn('隐藏工具栏', popup).click()
      await expect(toolbox).toHaveCount(0)
      await btn('显示工具栏', popup).click()
      await place('tools', '右侧')
      await key('Escape')
      await expect(popup).toHaveCount(0)
      await expect(toolbox).toHaveAttribute('data-side', 'right')
      await drag(btn('移动工具栏'), { x: 650, y: 68 }, true)
      await expect(toolbox).toHaveAttribute('data-side', 'right')
      await drag(
        btn('移动工具栏'),
        { x: 650, y: 68 },
        false,
        async () => await expect(q('.ws-drop')).toHaveAttribute('data-target', 'top'),
      )
      await expect(toolbox).toHaveAttribute('data-side', 'top')
      await expect(popup).toHaveCount(0)
      await noOverlap()
      samples.top = await dimensions()
      await screenshot('horizontal')
    }
    if (name === 'dock') {
      const n = '调整参数面板宽度'
      const original = (await box(inspector)).width
      await change(n, -72, 0, true)
      assert.equal((await box(inspector)).width, original)
      await change(n, -64, 0)
      assert.equal((await box(inspector)).width, original + 64)
      const sep = page.getByRole('separator', { name: n })
      await sep.press('ArrowRight')
      assert.equal((await box(inspector)).width, original + 56)
      await sep.dblclick()
      assert.equal((await box(inspector)).width, original)
      await drag(btn('移动参数面板'), { x: 34, y: 365 }, false, async () => {
        await expect(q('.ws-drop')).toHaveAttribute('data-target', 'left')
        // A CSS-scale screenshot can change DPR and release pointer capture.
        // Inspect the live drop target without interrupting the user's drag.
        assert.ok((await box(q('.ws-proposed'))).x < 100)
      })
      await expect(inspector).toHaveAttribute('data-edge', 'left')
      await expect(btn('独立参数窗口', inspector)).toHaveCount(0)
      const grip = btn('移动参数面板')
      await expect(grip).toHaveAttribute('title', /独立窗/)
      await grip.click()
      await expect(btn('独立窗', popup)).toBeVisible()
      await close()
      assert.ok((await box(q('.panel-rail'))).x < (await box(q('.inspector'))).x)
      await key('Control+b')
      await expect(q('.inspector')).toBeHidden()
      await expect(q('.panel-rail')).toBeVisible()
      await panel('混色')
      await expect(q('.inspector')).toBeVisible()
      await drag(btn('移动参数面板'), { x: 655, y: 185 })
      await expect(inspector).toHaveAttribute('data-edge', 'floating')
      await expect(btn('独立参数窗口', inspector)).toBeVisible()
      await expect(inspector).toHaveCSS('position', 'absolute')
      const before = await box(inspector)
      await change(n, 50, 0)
      await change('调整参数面板高度', 0, -88)
      const after = await box(inspector)
      assert.equal(after.width, before.width + 50)
      assert.equal(after.height, before.height - 88)
      await screenshot('floating')
      await btn('收起参数面板').click()
      await expect(q('.panel-rail')).toBeHidden()
      await btn('展开参数面板').click()
      await drag(btn('移动参数面板'), { x: 1431, y: 391 })
      await expect(inspector).toHaveAttribute('data-edge', 'right')
      await expect(btn('独立参数窗口', inspector)).toHaveCount(0)
      await panel('调色')
    }
    if (name === 'film') {
      await change('调整胶片条高度', 0, -54)
      assert.equal((await box(q('.film'))).height, 188)
      await btn('移动胶片条').click()
      await place('film', '顶部')
      await expect(strip).toHaveAttribute('data-side', 'top')
      await expect(popup).toHaveCount(0)
      await drag(btn('移动胶片条'), { x: 16, y: 420 })
      await expect(strip).toHaveAttribute('data-side', 'left')
      samples.vertical = await dimensions()
      await expect(q('.fs-dock-heading')).toBeVisible()
      const checkRows = async () => {
        const gap = await q('.fs-rail').evaluate((rail) => {
          const items = [...rail.querySelectorAll('.fs-item')]
          const columns = getComputedStyle(rail).gridTemplateColumns.split(' ').length
          return items[columns].getBoundingClientRect().top - items[0].getBoundingClientRect().bottom
        })
        assert.ok(gap > 3, 'overlapping filmstrip thumbnails')
      }
      await checkRows()
      await noOverlap()
      await screenshot('portrait-layout')
      await change('调整胶片条宽度', 96, 0)
      assert.equal((await box(q('.film'))).width, 268)
      await expect
        .poll(() =>
          q('.fs-rail').evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(' ').length),
        )
        .toBe(2)
      await checkRows()
      await btn('收起胶片条').click()
      await expect(strip).toHaveAttribute('data-folded', 'true')
      const meta = q('.isv-meta')
      await btn('下一张', strip).click()
      await expect(meta).not.toContainText('IMG_3023.JPG')
      await btn('上一张', strip).click()
      await expect(meta).toContainText('IMG_3023.JPG')
      await key('Control+j')
      await expect(strip).toHaveAttribute('data-folded', 'false')
      await expect(q('.fs-item[data-current=true]')).toBeInViewport()
      await key('i')
      await expect(q('.fs-info')).toBeVisible()
      assert.ok((await box(q('.fs-info'))).x > (await box(stage)).x)
      await key('i')
    }
    if (name === 'order') {
      const item = (n) => btn(n, q('.panel-rail'))
      const before = await order()
      assert.ok(!before.includes('质感'))
      await expect(item('衣物')).toHaveAttribute('aria-keyshortcuts', 'Alt+ArrowUp Alt+ArrowDown')
      await expect(item('衣物')).toHaveAttribute('title', '衣物')
      await item('衣物').press('Alt+ArrowUp')
      assert.equal((await order())[1], '衣物')
      await drag(item('衣物'), await center(item('混色')))
      assert.equal((await order())[3], '衣物')
      await expect(item('调色')).toHaveAttribute('aria-current', 'page')
      await item('衣物').click({ button: 'right' })
      await expect(page.getByRole('menu')).toHaveCount(0)
      await item('衣物').press('Shift+F10')
      await expect(page.getByRole('menu')).toHaveCount(0)
      assert.equal((await order())[3], '衣物')
      await layout('恢复默认')
      assert.deepEqual(await order(), before)
    }
    if (name === 'presets') {
      const shelf = q('.look-shelf')
      const quick = btn('预设', toolbox)
      const leftShelf = async () => {
        await expect(shelf).toHaveAttribute('data-dual', 'true')
        const [tools, looks, photo] = await Promise.all([box(toolbox), box(shelf), box(stage)])
        assert.ok(Math.abs(tools.x + tools.width - looks.x) <= 1)
        assert.ok(Math.abs(looks.x + looks.width - photo.x) <= 1)
        await expect(btn('关闭预设', shelf)).toBeInViewport({ ratio: 0.98 })
        await expect(btn('保存预设')).toHaveCount(0)
        const share = btn('导出', shelf)
        await expect(share).toBeInViewport({ ratio: 0.98 })
        await share.click()
        await expect(btn('保存当前效果为预设', shelf)).toBeInViewport({ ratio: 0.98 })
        await share.click()
        await expect(share).toHaveAttribute('aria-expanded', 'false')
      }
      await expect(shelf).toHaveCount(0)
      await expect(btn('保存预设', q('.sync-bar'))).toBeVisible()
      await quick.click()
      await leftShelf()
      await expect(q('.ac-panel')).toBeVisible()
      // Keep save and close usable while selecting more photos in the
      // narrowest pinned layout, before the inspector starts auto-folding.
      await page.setViewportSize({ width: 1144, height: 700 })
      await expect(btn('一键批量修图', strip)).toHaveCount(0)
      await btn('IMG_3023.JPG', strip).click()
      await btn('IMG_3024.JPG', strip).click({ modifiers: ['Control'] })
      await expect(shelf.locator('.lb-batch-scope')).toContainText('已选 2 张')
      await leftShelf()
      await noOverlap()
      await btn('只选本张', shelf).click()
      await btn('关闭预设', shelf).click()
      await expect(btn('保存预设', q('.sync-bar'))).toBeVisible()
      await page.setViewportSize({ width: 1440, height: 900 })
      await quick.click()
      await expect(btn('跟随参数面板')).toHaveCount(0)
      await expect(btn('固定到对侧')).toHaveCount(0)
      await leftShelf()
      await panel('调色')
      await expect(q('.ac-panel')).toBeVisible()
      await expect(shelf).toBeVisible()
      await screenshot('pinned')
      const prior = await box(shelf)
      await change('调整预设面板宽度', 24, 0)
      assert.equal((await box(shelf)).width, prior.width + 24)
      await page.setViewportSize({ width: 1024, height: 668 })
      await expect(inspector).toHaveAttribute('data-folded', 'true')
      await leftShelf()
      await expect(q('.ac-panel')).toBeHidden()
      await expect(q('.panel-rail')).toBeVisible()
      await noOverlap()
      await screenshot('presets-compact')
      await key('Escape')
      await expect(shelf).toHaveCount(0)
      await expect(q('.ac-panel')).toBeVisible()
      await key('Shift+s')
      await leftShelf()
      await panel('混色')
      await expect(shelf).toHaveCount(0)
      await expect(inspector).toHaveAttribute('data-folded', 'false')
      await panel('调色')
      await quick.click()
      await expect(inspector).toHaveAttribute('data-folded', 'true')
      await page.setViewportSize({ width: 1440, height: 900 })
      await expect(q('.ac-panel')).toBeVisible()
      await leftShelf()
      assert.equal((await box(shelf)).width, prior.width + 24)
      await btn('关闭预设').click()
      await expect(shelf).toHaveCount(0)

      // A deliberate fold must survive the same open / close cycle.
      await btn('收起参数面板').click()
      await quick.click()
      await leftShelf()
      await expect(inspector).toHaveAttribute('data-folded', 'true')
      await quick.click()
      await expect(shelf).toHaveCount(0)
      await expect(inspector).toHaveAttribute('data-folded', 'true')
    }
    if (name === 'small') {
      await page.setViewportSize({ width: 1024, height: 668 })
      await layout('竖片')
      await btn('显示工具名称').click()
      await noOverlap()
      await record('small-vertical')
      await layout('横排')
      await noOverlap()
      await record('small-top')
      await layout('大画布')
      await expect(q('.fs-fold')).toHaveAttribute('aria-expanded', 'false')
      await expect(q('.inspector')).toBeHidden()
      await key('f')
      await expect(toolbox).toBeHidden()
      await expect(q('.topbar')).toBeHidden()
      assert.equal((await box(stage)).height, 668)
      await key('f')
      await expect(q('.fs-fold')).toHaveAttribute('aria-expanded', 'false')
      await btn('展开参数面板').click()
      await btn('展开胶片条').click()
      await panel('人像')
      await expect(q('.guard-panel')).toHaveAttribute('data-state', 'missing')
      await expect(q('.guard-panel input[aria-label="启用背景保护"]')).toBeChecked()
      await noOverlap()
      await screenshot('small-missing')
      await panel('调色')
      await page.setViewportSize({ width: 1440, height: 900 })
    }
    if (name === 'unified') {
      await layout('横排')
      await expect(q('.top-tabs,.creative-desk,.panel-rail [data-panel="预设"]')).toHaveCount(0)
      await expect(btn('AI 生成', toolbox)).toBeVisible()
      await expect(btn('预设', toolbox)).toBeVisible()
      await btn('移动参数面板').click()
      await place('panel', '左侧')
      await expect(inspector).toHaveAttribute('data-edge', 'left')
      await btn('收起参数面板').click()
      await panel('图层')
      await expect(q('.cr-layers')).toBeVisible()
      await noOverlap()
      await screenshot('layers-left')
      await btn('图库', strip).click()
      await expect(trigger).toHaveCount(0)
      await expect(q('.work.gallery')).toBeVisible()
      await expect(q('.fs-fold')).toHaveCount(0)
      await btn('返回修图', strip).click()
      await expect(q('.cr-layers')).toBeVisible()
      await expect(toolbox).toHaveAttribute('data-side', 'top')
      await expect(inspector).toHaveAttribute('data-edge', 'left')
      await expect(btn('一键批量修图', strip)).toHaveCount(0)
      await btn('IMG_3023.JPG', strip).click()
      await btn('预设', toolbox).click()
      await expect(q('.lb-batch-scope')).toHaveCount(0)
      await btn('IMG_3024.JPG', strip).click({ modifiers: ['Control'] })
      await expect(q('.lb-batch-scope')).toContainText('已选 2 张')
      await btn('全选可见').click()
      await expect(q('.lb-batch-scope')).toContainText('已选 13 张')
      await btn('只选本张').click()
      await expect(q('.lb-batch-scope')).toHaveCount(0)
      await expect(q('.lb-book')).toBeVisible()
      await btn('关闭预设').click()
    }
    if (name === 'profiles') {
      await layout('竖片')
      await change('调整胶片条宽度', 36, 0)
      await btn('人像', q('.panel-rail')).press('Alt+ArrowUp')
      await open()
      await btn('保存当前布局', popup).click()
      await popup.getByLabel('布局名称').fill('横屏修人像')
      await btn('保存', popup).click()
      await expect(btn('横屏修人像', popup)).toHaveAttribute('aria-pressed', 'true')
      await btn('恢复默认', popup).click()
      await expect(strip).toHaveAttribute('data-side', 'bottom')
      await btn('横屏修人像', popup).click()
      await expect(strip).toHaveAttribute('data-side', 'left')
      assert.equal((await box(q('.film'))).width, 208)
      assert.equal((await order())[0], '人像')
      await expect(btn('撤销')).toBeDisabled()
      await expect.poll(digest).toBe(first)
    }
  }
  for (const name of run) {
    try {
      if (name !== run[0]) {
        await page.setViewportSize({ width: 1440, height: 900 })
        if (await popup.count()) await close()
        if (!(await trigger.isVisible())) await key('Escape')
        if (await q('.work.gallery').count()) await btn('返回修图', strip).click()
        await layout('标准')
        await panel('调色')
      }
      await single(name)
    } catch (e) {
      failures.push(name)
      console.error(name, e.message.slice(0, 720))
      await record('failure-' + name)
      await page.mouse.up()
      await key('Escape')
    }
  }
  await writeFile(join(ctx.work, 'geometry.json'), JSON.stringify(samples, null, 2))
})
if (run.includes('profiles') && !failures.includes('profiles')) {
  await session(ctx, async ({ page, btn }) => {
    const film = page.locator('.film')
    await expect(page.locator('.fs-root')).toHaveAttribute('data-side', 'left')
    assert.equal(Math.round((await film.boundingBox()).width), 208)
    await expect(page.locator('.panel-rail [data-panel]').first()).toHaveText('人像')
    await btn('工作区布局').click()
    const dlg = page.locator('dialog.ws-menu')
    await btn('删除布局「横屏修人像」', dlg).click()
    await btn('确认删除', dlg).click()
    await expect(btn('横屏修人像', dlg)).toHaveCount(0)
    await btn('恢复默认', dlg).click()
    await expect(page.locator('.fs-root')).toHaveAttribute('data-side', 'bottom')
    await btn('关闭布局', dlg).click()
  })
}
assert.deepEqual(failures, [])
console.log('停靠与布局验收通过', run.join(', '))
