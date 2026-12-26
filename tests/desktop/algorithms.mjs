// Independent profile, bundled sample and verified local weights only.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { manifest } from '../../desktop/models/manifest.cjs'
import { workspace, session, expect } from './session.mjs'
import { differences } from './effect-report.mjs'
const ctx = await workspace(
  'algorithms',
  manifest.map((m) => m.id),
)
let final
await session(ctx, async ({ page, btn, work, panel, numeric, digest, screenshot, savePng }) => {
  const original = await digest()
  const center = page.locator('.model-center')
  const dialog = page.getByRole('dialog', { name: '本图对比' })
  const action = (name) => btn(name, dialog)
  const selected = (feature, id) =>
    expect(btn(id, center.locator('[data-feature=' + feature + ']'))).toHaveAttribute('aria-pressed', 'true')
  const open = async () => {
    await btn('模型中心', page.locator('.head-right')).click()
    await expect(center.locator('.mc-state.ready')).toHaveCount(manifest.length)
    await btn('算法选择', center).click()
  }
  const fit = async (selector) =>
    expect(await selector.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(2)
  await open()
  await selected('upscale', 'Real-ESRGAN')
  await selected('noise', 'DRUNet')
  await selected('pose', '精细姿态')
  await selected('texture', '高低频')
  await selected('match', '智能匹配')
  await fit(center.locator('.mc-scroll'))
  await screenshot('methods')
  const handle = dialog.getByRole('slider', { name: '对比分割线' })
  const left = dialog.getByLabel('左侧算法', { exact: true })
  const right = dialog.getByLabel('右侧算法', { exact: true })
  const wait = async () => {
    await expect(handle).toBeVisible()
    await expect(action('右侧设为默认')).toBeEnabled()
    await expect(action('左侧设为默认')).toBeEnabled()
    await expect(dialog.locator('.ar-card').filter({ hasText: '本次' })).toHaveCount(2)
    await fit(dialog.locator('.ar-controls'))
  }
  await expect(center.locator('.ms-compare')).toHaveCount(9)
  const inspect = async (key, label) => {
    const temporary = dialog.locator('canvas[aria-label="临时查看"]')
    await handle.focus()
    await page.keyboard.down(key)
    await expect(temporary).toBeVisible()
    await expect(dialog.locator('.ar-badge')).toHaveText(label)
    await page.keyboard.up(key)
    await expect(temporary).toHaveCount(0)
    await expect(handle).toBeFocused()
  }
  for (const [key, a, b, c] of [
    ['faces', 'group', 'base'],
    ['pose', 'heavy', 'lite'],
    ['repair', 'neural', 'classic', 'hybrid'],
    ['tone', 'neural', 'classic'],
    ['texture', 'frequency', 'neutral', 'smooth'],
  ]) {
    const section = center.locator('[data-feature=' + key + ']')
    const first = await section.locator('button[aria-pressed=true]').getAttribute('aria-label')
    await section.locator('.ms-compare').click()
    await wait()
    await expect(left).toHaveValue(a)
    await expect(right).toHaveValue(b)
    if (key === 'faces') {
      for (const note of await dialog.locator('.ar-card p').allInnerTexts()) assert.match(note, /1\s*张脸/)
    } else if (key === 'pose') {
      await expect(dialog.locator('.ar-card p').first()).toContainText('姿态')
    } else {
      await expect(action('200%')).toHaveAttribute('aria-pressed', 'true')
      await action('适合窗口').click()
      await action('人脸').click()
      await expect(action('200%')).toHaveAttribute('aria-pressed', 'true')
    }
    await inspect('Space', '原图')
    await screenshot('compare-' + key)
    if (c) {
      await right.selectOption(c)
      await wait()
      await expect(right).toHaveValue(c)
    }
    await action('查看差异').click()
    await expect(dialog.locator('canvas[aria-label="放大差异"]')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()
    await selected(key, first)
    assert.equal(await digest(), original, key + ' comparison must not change the photo')
  }
  for (const [key, a, b, c] of [
    ['noise', 'drunet', 'denoise', 'manual'],
    ['upscale', 'detail', 'quick', 'bicubic'],
    ['depth', 'depth-full', 'depth'],
    ['cutout', 'matte', 'semantic'],
  ]) {
    const button = center.locator('[data-feature=' + key + '] .ms-compare')
    await button.click()
    await wait()
    await expect(left).toHaveValue(a)
    await expect(right).toHaveValue(b)
    if (key === 'depth') await action('同灯位').click()
    if (key === 'cutout') await action('浅色背景').click()
    if (key === 'upscale') {
      await inspect('a', /Real-ESRGAN/)
      await inspect('b', /QuickSRNet/)
      const hold = action('按住查看原图')
      await hold.hover()
      await page.mouse.down()
      await expect(dialog.locator('canvas[aria-label="临时查看"]')).toHaveAttribute('width', '320')
      await page.mouse.move(10, 10)
      await page.mouse.up()
      await expect(hold).toHaveAttribute('aria-pressed', 'false')
    }
    await screenshot('compare-' + key)
    await handle.focus()
    const start = Number(await handle.getAttribute('aria-valuenow'))
    await handle.press('ArrowLeft')
    await expect.poll(async () => Number(await handle.getAttribute('aria-valuenow'))).toBeLessThan(start)
    await action('200%').click()
    await action('查看差异').click()
    await expect(dialog.locator('canvas[aria-label="放大差异"]')).toBeVisible()
    await screenshot('delta-' + key)
    await action('分割对比').click()
    await action('交换左右').click()
    await expect(left).toHaveValue(b)
    if (c) {
      await right.selectOption(c)
      await wait()
      await expect(right).toHaveValue(c)
      await action('选择对比区域').click({ position: { x: 95, y: 54 } })
      await wait()
    }
    if (key === 'cutout') {
      await page.keyboard.press('Escape')
      await expect(dialog).toBeHidden()
      await expect(center).toBeVisible()
      await selected('cutout', '精细抠图')
    } else {
      await action('左侧设为默认').click()
      await expect(dialog).toBeHidden()
      await selected(key, { noise: 'NAFNet', upscale: 'QuickSRNet', depth: '轻量版' }[key])
    }
    assert.equal(await digest(), original, 'comparison must not alter the source photo')
  }
  await page.setViewportSize({ width: 1120, height: 680 })
  await fit(center.locator('.mc-scroll'))
  await screenshot('compact')
  await btn('关闭', center).click()
  await panel('调色')
  await btn('选择降噪算法').click()
  await expect(center.locator('[data-feature=noise]')).toBeInViewport()
  await btn('关闭', center).click()
  await page.setViewportSize({ width: 1440, height: 900 })
  await panel('质感')
  await expect(page.getByRole('slider', { name: '全图超清' })).toHaveValue('35')
  await numeric('全图超清', 45)
  const output = join(work, 'enlarge')
  await screenshot('quick')
  const quick = await savePng(output, 'quick')
  assert.deepEqual([quick.width, quick.height], [3072, 2048])
  await btn('经典放大').click()
  const classic = await savePng(output, 'classic')
  assert.ok(differences(quick, classic).changedPixels > 1000)
  await btn('选择算法').click()
  await expect(center.locator('[data-feature=upscale]')).toBeInViewport()
  await btn('Real-ESRGAN', center).click()
  await btn('关闭', center).click()
  await btn('AI 超清', page.getByRole('group', { name: '放大方式' })).click()
  await expect(page.getByRole('slider', { name: '全图超清' })).toHaveValue('65')
  const real = await savePng(output, 'real')
  assert.ok(differences(real, quick).changedPixels > 1000)
  assert.ok(differences(real, classic).changedPixels > 1000)
  await btn('重置效果').click()
  await open()
  await btn('画质优先', center).click()
  await btn('关闭', center).click()
  await panel('人像')
  await expect(page.locator('.pt-status')).toContainText('1 张脸')
  await btn('自然美肤').click()
  await expect(page.locator('.blocker')).toBeHidden()
  await expect(btn('AI 匀肤')).toHaveAttribute('aria-pressed', 'true')
  await expect(btn('AI 祛瑕')).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByRole('slider', { name: '高低频磨皮' })).toHaveValue('34')
  const beauty = await digest()
  assert.notEqual(beauty, original)
  await screenshot('preferred')
  await open()
  await btn('轻量优先', center).click()
  await btn('关闭', center).click()
  assert.equal(await digest(), beauty)
  await page.keyboard.press('Control+z')
  await expect.poll(digest).toBe(original)
  await expect(page.locator('.pt-status')).toContainText('1 张脸')
  await btn('自然美肤').click()
  await expect(page.getByRole('slider', { name: '质感磨皮' })).toHaveValue('32')
  await expect(btn('经典匀肤')).toHaveAttribute('aria-pressed', 'true')
  await expect(btn('经典')).toHaveAttribute('aria-pressed', 'true')
  await btn('跨照片人物匹配').click()
  await expect(page.getByLabel('只手选')).toBeChecked()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('dialog', { name: '跨照片人物匹配' })).toBeHidden()
  final = await digest()
  assert.notEqual(final, beauty)
  assert.notEqual(final, original)
  await expect(page.getByText('已保存到本机', { exact: true })).toBeVisible()
})
await session(ctx, async ({ page, btn, digest }) => {
  await expect.poll(digest).toBe(final)
  await btn('模型中心', page.locator('.head-right')).click()
  const center = page.locator('.model-center')
  await btn('算法选择', center).click()
  for (const label of ['只手选', '轻量姿态', '快速降噪', 'QuickSRNet', '质感磨皮']) {
    await expect(btn(label, center)).toHaveAttribute('aria-pressed', 'true')
  }
  await btn('关闭', center).click()
  console.log('九组算法本图比较、偏好切换、两种美肤、三种放大与重启均通过')
})
