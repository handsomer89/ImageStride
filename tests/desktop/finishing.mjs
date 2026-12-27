// Run with the built-in sample in an isolated, offline library.
import { strict as assert } from 'node:assert'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { workspace, session, expect } from './session.mjs'

const context = await workspace('finishing')
let saved
await session(context, async ({ app, page, btn, numeric, digest, savePng, work, screenshot }) => {
  // This unrelated edit must survive every reset/disable action here.
  await numeric('色温', 7)
  const base = await digest()
  await expect(btn('后调色', page.locator('.ac-panel'))).toHaveCount(0)
  await btn('后调色', page.locator('.panel-rail')).click()
  const root = page.locator('.fin-panel')
  await expect(root).toBeVisible()
  await expect(root.locator('.panel-title > span')).toHaveText('后调色')
  const button = (name) => btn(name, root)
  const slider = (name) => root.getByRole('slider', { name, exact: true })
  await numeric('后调色曝光', 0.17)
  await numeric('RGB 输入黑场', 8)
  await numeric('RGB 伽马', 1.21)
  const bright = await digest()
  assert.notEqual(bright, base)
  await button('蓝色阶').click()
  await numeric('蓝 输出黑场', 16)
  await button('RGB色阶').click()
  await expect(slider('RGB 伽马')).toHaveValue('1.21')
  await button('光线和颜色').click()
  await button('色阶').click()
  await button('颜色分级').click()
  const beforeWheel = await digest()
  const wheel = button('阴影色轮')
  await wheel.scrollIntoViewIfNeeded()
  const box = await wheel.boundingBox()
  const point = (x, y) => [box.x + x * box.width, box.y + y * box.height]
  await page.mouse.move(...point(0.5, 0.5))
  await page.mouse.down()
  await page.mouse.move(...point(0.34, 0.59), { steps: 6 })
  await page.mouse.up()
  await expect(slider('阴影分级饱和度')).not.toHaveValue('0')
  const graded = await digest()
  assert.notEqual(graded, beforeWheel)
  // Only this group is bypassed. The prior exposure and levels remain
  // visible. Releasing outside the panel must not append a history step.
  const compare = button('按住查看颜色分级调整前')
  await compare.hover()
  await page.mouse.down()
  try {
    await expect(compare).toHaveAttribute('aria-pressed', 'true')
    await expect.poll(digest).toBe(beforeWheel)
    await page.mouse.move(4, 4)
  } finally {
    await page.mouse.up()
  }
  await expect(compare).toHaveAttribute('aria-pressed', 'false')
  await expect.poll(digest).toBe(graded)
  await page.keyboard.press('Control+z')
  await expect.poll(digest).toBe(beforeWheel)
  await page.keyboard.press('Control+y')
  await expect.poll(digest).toBe(graded)
  await button('分级高光').click()
  await numeric('高光分级饱和度', 21)
  await numeric('分级平衡', 18)
  await button('可选颜色').click()
  await numeric('可选颜色 红色 青色', -8)
  await button('选择蓝色范围').click()
  await numeric('可选颜色 蓝色 黄色', -18)
  await button('绝对').click()
  await screenshot('grading')
  await button('校准').click()
  await numeric('蓝原色色相', -22)
  await numeric('校准阴影色调', -7)
  await numeric('后调色总强度', 75)
  const combo = await digest()
  assert.notEqual(combo, graded)
  await button('启用后调色').click()
  await expect.poll(digest).toBe(base)
  await button('启用后调色').click()
  await expect.poll(digest).toBe(combo)
  await button('重置后调色').click()
  await expect.poll(digest).toBe(base)
  await page.keyboard.press('Control+z')
  await expect.poll(digest).toBe(combo)
  await button('导出 LUT').click()
  for (const size of [33, 17]) {
    const target = join(work, 'finish-' + size + '.cube')
    await app.evaluate(({ session }, target) => {
      session.defaultSession.once('will-download', (_event, item) => item.setSavePath(target))
    }, target)
    await button(size + ' 阶').click()
    await button('导出 .cube').click()
    await expect
      .poll(() =>
        readFile(target, 'utf8')
          .then((t) => t.trimEnd().split('\n').length)
          .catch(() => 0),
      )
      .toBe(size ** 3 + 5)
    assert.equal((await readFile(target, 'utf8')).split('\n')[2], 'LUT_3D_SIZE ' + size)
  }
  await button('导出 LUT').click()
  assert.equal(await digest(), combo)
  await page.setViewportSize({ width: 1120, height: 680 })
  assert.ok(await root.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await page.setViewportSize({ width: 1440, height: 900 })
  await btn('保存预设').click()
  await expect(
    page.locator('.sy-dialog').getByRole('checkbox', { name: '后调色', exact: true }),
  ).toBeChecked()
  await page.getByLabel('预设名称', { exact: true }).fill('后调色测试')
  await page.locator('.sy-confirm').click()
  await expect(page.locator('.sy-dialog')).toBeHidden()
  const output = await savePng(join(work, 'result'), 'finished')
  assert.deepEqual([output.width, output.height], [1536, 1024])
  assert.equal(
    output.data.reduce((s, v) => (Math.imul(31, s) + v) | 0, 3),
    combo,
  )
  await expect(page.getByText('已保存到本机', { exact: true })).toBeVisible()
  saved = combo
})
await session(context, async ({ panel, page, digest, openDevelop }) => {
  await expect.poll(digest).toBe(saved)
  await panel('后调色')
  await expect(page.getByRole('slider', { name: '后调色总强度', exact: true })).toHaveValue('75')
  await panel('调色')
  await openDevelop('白平衡')
  await expect(page.getByRole('slider', { name: '色温', exact: true })).toHaveValue('7')
  console.log('后调色分级、色阶、可选颜色、校准、撤销、预设保存、导出与重开验证通过')
})
