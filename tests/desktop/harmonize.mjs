// The existing demo and one virtual copy. No user files, model or network.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { differences, report } from './effect-report.mjs'
import { session, workspace, expect } from './session.mjs'

const ctx = await workspace('harmonize')
const original = 'IMG_3023.JPG',
  copy = 'IMG_3023_副本.JPG',
  other = 'IMG_3025.JPG'
let changed
await session(ctx, async ({ page, btn, panel, openDevelop, numeric, digest, screenshot }) => {
  const win = page.getByRole('dialog', { name: '多图色彩统一' })
  const action = (name) => btn(name, win)
  const select = async (name) => {
    await btn(name).click()
    await expect(page.locator('.isv-meta')).toContainText(name)
    await openDevelop('光线')
  }
  const slider = page.getByRole('slider', { name: '曝光', exact: true })
  await panel('调色')
  await btn(original).click({ button: 'right' })
  await page.getByRole('menuitem', { name: '创建虚拟副本' }).click()
  await expect(page.locator('.isv-meta')).toContainText(copy)
  await select(other)
  await numeric('曝光', 1.4)
  await select(original)
  await numeric('曝光', -0.65)
  const before = await digest()
  for (const name of [copy, other]) await btn(name).click({ modifiers: ['Control'] })
  const open = async () => {
    await btn('多图色彩统一').click()
    await expect(win).toBeVisible()
    await expect(action('选中照片 · 3')).toHaveAttribute('aria-pressed', 'true')
    await action('查看 ' + copy).click()
    await expect(win.getByRole('status')).toHaveText('分析完成')
    await expect(win.locator('canvas[aria-label="统一后预览"]')).toBeVisible()
  }
  await open()
  await screenshot('reference')
  await action('调整前后').click()
  await expect(win.locator('canvas[aria-label="调整前预览"]')).toBeVisible()
  const hash = () =>
    win.locator('.hm-picture canvas').evaluateAll((list) =>
      list.map((c) =>
        c
          .getContext('2d')
          .getImageData(0, 0, c.width, c.height)
          .data.reduce((sum, n) => (Math.imul(31, sum) + n) | 0, 1),
      ),
    )
  const result = await hash()
  assert.equal(result.length, 2)
  assert.notEqual(result[0], result[1])
  await page.keyboard.down('Space')
  await expect(action('按住看调整前')).toHaveAttribute('aria-pressed', 'true')
  assert.deepEqual(await hash(), [result[0], result[0]])
  await page.keyboard.up('Space')
  await expect(action('按住看调整前')).toHaveAttribute('aria-pressed', 'false')
  await action('对照参考').click()
  await action('设为参考').click()
  await expect(win.locator('.hm-picture figcaption').first()).toContainText(copy)
  await expect(win.locator('canvas[aria-label="统一后预览"]')).toBeVisible()
  await action('设为参考').click()
  await expect(win.locator('.hm-picture figcaption').first()).toContainText(original)
  await page.setViewportSize({ width: 1080, height: 690 })
  await expect(win.locator('canvas[aria-label="统一后预览"]')).toBeVisible()
  for (const selector of ['.hm-header', '.hm-main', '.hm-options', '.hm-foot']) {
    assert.ok(await win.locator(selector).evaluate((el) => el.scrollWidth <= el.clientWidth + 1), selector)
  }
  await screenshot('compact')
  await action('取消').click()
  await expect(win).toBeHidden()
  assert.equal(await digest(), before)
  await page.setViewportSize({ width: 1440, height: 900 })
  await open()
  for (const key of ['统一白平衡', '统一影调', '统一色彩'])
    await win.getByLabel(key, { exact: true }).uncheck()
  await expect(action('应用到 1 张')).toBeEnabled()
  const custom = win.getByLabel('本张单独设置强度', { exact: true })
  await custom.check()
  await numeric('本图强度', 0)
  await expect(action('应用到 0 张')).toBeDisabled()
  await action('查看 ' + other).click()
  await expect(custom).not.toBeChecked()
  await action('查看 ' + copy).click()
  await expect(custom).toBeChecked()
  await expect(win.getByRole('slider', { name: '本图强度' })).toHaveValue('0')
  await custom.uncheck()
  await expect(action('应用到 1 张')).toBeEnabled()
  await win.getByLabel('参与统一 ' + copy, { exact: true }).uncheck()
  await expect(action('应用到 0 张')).toBeDisabled()
  await win.getByLabel('参与统一 ' + copy, { exact: true }).check()
  await win.getByLabel('保留手动调整', { exact: true }).uncheck()
  await expect(action('应用到 2 张')).toBeEnabled()
  await action('应用到 2 张').click()
  await expect(win).toBeHidden()
  assert.equal(await digest(), before)
  await select(copy)
  await expect.poll(async () => Number(await slider.inputValue())).toBeLessThan(-0.2)
  changed = await slider.inputValue()
  await select(other)
  await expect(slider).not.toHaveValue('1.4')
  await page.keyboard.press('Control+z')
  await expect(slider).toHaveValue('1.4')
  await select(copy)
  await expect(slider).toHaveValue(changed)
  await page.keyboard.press('Control+z')
  await expect(slider).toHaveValue('0')
  await page.keyboard.press('Control+y')
  await expect(slider).toHaveValue(changed)
  await select(other)
  await expect(slider).toHaveValue('1.4')
  await page.keyboard.press('Control+y')
  await expect(slider).not.toHaveValue('1.4')
  await expect(page.getByText('已保存到本机', { exact: true })).toBeVisible()
})
await session(ctx, async ({ page, btn, openDevelop, numeric, savePng, screenshot, work }) => {
  await btn(copy).click()
  await openDevelop('光线')
  await expect(page.getByRole('slider', { name: '曝光', exact: true })).toHaveValue(changed)
  console.log('多图色彩统一已核对参考切换、实际预览、手调保护、撤销重做与重启')

  // Four full-size exports, all from the same known demo asset. Do not
  // compare screenshots, and never accept a path to a user photograph.
  const samples = await page.evaluate(async () => {
    const lib = await window.imageStride.load()
    if (lib.active !== 'demo' || lib.projects.length !== 1) throw Error('限内置示例项目')
    return lib.projects[0].photos.filter((photo) => photo.sample === -1).map((photo) => photo.name)
  })
  assert.ok(samples.includes(original) && samples.includes(copy))
  const slider = (key) => page.getByRole('slider', { name: key, exact: true })
  const focus = async (name) => {
    await btn(name).click()
    await expect(page.locator('.isv-meta')).toContainText(name)
  }
  await focus(original)
  await btn('重置效果').click()
  const anchor = await savePng(join(work, 'check'), 'reference')
  await focus(copy)
  await btn('重置效果').click()
  await numeric('曝光', -0.65)
  await numeric('色温', 22)
  await numeric('色调', 24)
  const uncorrected = await savePng(work, 'original')
  const variants = []
  const win = page.getByRole('dialog', { name: '多图色彩统一' })
  for (const [name, strength, exposureOnly] of [
    ['classic', 100, true],
    ['neural', 75, false],
    ['hybrid', 100, false],
  ]) {
    await focus(original)
    await btn(copy).click({ modifiers: ['Control'] })
    await btn('多图色彩统一').click()
    await expect(win.getByRole('status')).toHaveText('分析完成')
    await win.getByLabel('保留手动调整', { exact: true }).uncheck()
    if (exposureOnly)
      for (const key of ['统一白平衡', '统一影调', '统一色彩'])
        await win.getByLabel(key, { exact: true }).uncheck()
    if (strength !== 75) await numeric('统一强度', strength)
    const commit = btn('应用到 1 张', win)
    await expect(commit).toBeEnabled()
    if (strength === 75) {
      await btn('调整前后', win).click()
      await screenshot('warm-before-after')
    }
    await commit.click()
    await expect(win).toBeHidden()
    await focus(copy)
    await openDevelop('白平衡')
    await openDevelop('光线')
    await expect(slider('曝光')).not.toHaveValue('-0.65')
    const output = await savePng(work, name)
    assert.deepEqual([output.width, output.height], [1536, 1024])
    variants.push(output)
    await page.keyboard.press('Control+z')
    await expect(slider('曝光')).toHaveValue('-0.65')
    await expect(slider('色温')).toHaveValue('22')
    await expect(slider('色调')).toHaveValue('24')
  }
  const mae = [uncorrected, ...variants].map((image) =>
    Number((differences(anchor, image).absoluteRGB / (3 * anchor.width * anchor.height)).toFixed(2)),
  )
  assert.ok(mae.slice(1).every((value) => value < mae[0]))
  assert.ok(mae[3] < mae[1])
  console.log('同一内置样片的 RGB 平均绝对误差', mae)
  await report(
    work,
    uncorrected,
    variants,
    ['仅曝光 100', '色彩统一 75', '色彩统一 100'],
    '同一人像模拟欠曝与暖光偏色。偏移原图、仅曝光、统一 75 和统一 100 相对参考的 RGB 平均绝对误差依次为 ' +
      mae.join(' / ') +
      '，越低越接近本张参考。',
    { x: 0.6, y: 0.37 },
  )
})
