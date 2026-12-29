// Exercise the packaged desktop UI with disposable sample edits and its own library.
// Run with node tests/desktop/features.mjs after packaging win-unpacked.
import pkg from '../../package.json' with { type: 'json' }
import assert from 'node:assert/strict'
import { access, mkdir, mkdtemp, realpath } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron, expect as baseExpect } from '@playwright/test'
import { acceptAgreement, openTestProject } from './accept-agreement.mjs'

const expect = baseExpect.configure({ timeout: 15_000 })
const root = fileURLToPath(new URL('../../', import.meta.url))
const executablePath = join(root, 'release', pkg.version, 'win-unpacked/ImageStride.exe')
await access(executablePath)
const local = join(root, '.local')
await mkdir(local, { recursive: true })
assert.equal(relative(await realpath(root), await realpath(local)), '.local')
const work = await mkdtemp(join(local, 'features-'))
const profile = join(work, 'profile')
await mkdir(profile)
console.log('桌面功能验收目录', work)

const button = (scope, name) => scope.getByRole('button', { name, exact: true })
const photo = (page) => page.locator('.isv-photo canvas').first()
async function capture(page, name) {
  await page.mouse.move(1, 1)
  await expect(page.locator('.notice')).toBeHidden()
  await page.evaluate(() => document.fonts.ready)
  await page.screenshot({ path: join(work, name + '.png'), scale: 'css', animations: 'disabled' })
}

// Compare sampled pixels, not just changed labels or selected controls.
function preview(page) {
  return photo(page).evaluate((image) => {
    const sample = document.createElement('canvas')
    sample.width = 128
    sample.height = 96
    const ctx = sample.getContext('2d')
    ctx.drawImage(image, 0, 0, 128, 96)
    const { data } = ctx.getImageData(0, 0, 128, 96)
    return data.reduce((n, channel) => (Math.imul(n, 31) + channel) >>> 0, 1)
  })
}

async function openHome(page) {
  await page.locator('.home-button').click()
  const home = page.locator('.project-home')
  await expect(home).toBeVisible()
  const cards = home.locator('.project-grid article')
  const name = await cards.first().locator('b').innerText()
  const search = home.getByPlaceholder('搜索项目')
  await search.fill('no-such-project')
  await expect(cards).toHaveCount(0)
  await expect(home.getByText('没有匹配的项目')).toBeVisible()
  await search.fill(name)
  await expect(cards).toHaveCount(1)
  await search.clear()
  await capture(page, '01-projects')
  await cards.first().locator('.cover').click()
  await expect(home).toBeHidden()
  await page.locator('.home-button').click()
  await button(home, '返回修图').click()
  await expect(photo(page)).toBeVisible()
  await expect(page.locator('.top-tabs')).toHaveCount(0)
  await expect(button(page.locator('.panel-rail'), '调色')).toHaveAttribute('aria-current', 'page')
  await expect(button(page.locator('.panel-rail'), '预设')).toHaveCount(0)
  await expect(button(page.locator('.tools'), '预设')).toBeVisible()
  await expect(button(page.locator('.fs-strip'), '一键批量修图')).toHaveCount(0)
  await capture(page, '02-develop')
}

async function curveAndMask(page) {
  const original = await preview(page)
  await page.keyboard.press('Control+f')
  const search = page.getByRole('dialog', { name: '搜索照片和功能' })
  await search.getByRole('searchbox').fill('RGB')
  await search.locator('button').filter({ hasText: '曲线' }).click()
  const chart = page.locator('.cv-plot svg')
  await expect(chart).toBeVisible()
  await button(page.locator('.cv-styles'), '对比').click()
  await expect(chart.locator('circle')).toHaveCount(5)
  const point = await chart.locator('circle').nth(2).boundingBox()
  await page.mouse.move(point.x + point.width / 2, point.y + point.height / 2)
  await page.mouse.down()
  await page.mouse.move(point.x + point.width / 2, point.y - 12, { steps: 4 })
  await page.mouse.up()
  assert.ok(Number(await page.getByLabel('曲线输出').inputValue()) > 128)
  await expect.poll(() => preview(page)).not.toBe(original)
  const curved = await preview(page)
  await capture(page, '03-curves')

  await button(page.locator('.panel-rail'), '局部').click()
  const panel = page.locator('.local-panel')
  await button(panel, '径向渐变').click()
  const overlay = button(panel, '显示蒙版')
  await expect(overlay).toHaveAttribute('aria-pressed', 'true')
  await expect.poll(() => preview(page)).not.toBe(curved)
  await capture(page, '04-local-mask')
  await overlay.click()
  await expect.poll(() => preview(page)).toBe(curved)
  const exposure = panel.getByLabel('曝光数值', { exact: true })
  await exposure.fill('0.35')
  await exposure.press('Enter')
  await expect(panel.getByRole('slider', { name: '曝光', exact: true })).toHaveValue('0.35')
  await expect.poll(() => preview(page)).not.toBe(curved)
  const local = await preview(page)
  await button(panel, '反选').click()
  await expect.poll(() => preview(page)).not.toBe(local)
  await button(panel, '反选').click()
  await expect.poll(() => preview(page)).toBe(local)
}

async function editLayer(page) {
  await button(page.locator('.panel-rail'), '图层').click()
  const layers = page.locator('.cr-layers')
  const before = await preview(page)
  await button(layers, '添加文字').click()
  const text = layers.getByLabel('图层文字')
  await text.fill('夏日原野')
  await text.press('Control+Enter')
  await layers.getByLabel('字体', { exact: true }).selectOption('SimSun')
  await expect.poll(() => preview(page)).not.toBe(before)
  const centered = await preview(page)
  const frame = await photo(page).boundingBox()
  await page.mouse.move(frame.x + frame.width / 2, frame.y + frame.height / 2)
  await page.mouse.down()
  await page.mouse.move(frame.x + frame.width * 0.22, frame.y + frame.height * 0.84, { steps: 6 })
  await page.mouse.up()
  const x = layers.getByRole('slider', { name: '水平 (%)' })
  const y = layers.getByRole('slider', { name: '垂直 (%)' })
  assert.ok(Math.abs(Number(await x.inputValue()) - 22) <= 1, '文字水平位置没有随拖动更新')
  assert.ok(Math.abs(Number(await y.inputValue()) - 84) <= 1, '文字垂直位置没有随拖动更新')
  await expect.poll(() => preview(page)).not.toBe(centered)
  await capture(page, '05-layers')
  await layers.getByTitle('隐藏图层').click()
  await expect.poll(() => preview(page)).toBe(before)
  await layers.getByTitle('显示图层').click()
  await expect.poll(() => preview(page)).not.toBe(before)
}

async function galleryAndCopy(page) {
  const source = await page.locator('.fs-item[data-current=true] .fs-photo').getAttribute('aria-label')
  const copy = source.replace(/(\.[^.]+)$/, '_副本$1')
  const photos = page.locator('.fs-photo')
  const count = await photos.count()
  await button(page, source).click({ button: 'right' })
  await page.getByRole('menuitem', { name: '创建虚拟副本' }).click()
  await expect(photos).toHaveCount(count + 1)
  await expect(page.locator('.isv-meta')).toContainText(copy)
  const text = page.getByLabel('图层文字')
  await expect(text).toHaveValue('夏日原野')
  await text.fill('草木与风')
  await text.press('Control+Enter')
  await button(page, source).click()
  await expect(text).toHaveValue('夏日原野')
  await button(page, copy).click()
  await expect(text).toHaveValue('草木与风')
  await button(page.locator('.fs-strip'), '图库').click()
  await expect(page.locator('.fs-gallery')).toBeVisible()
  await capture(page, '06-gallery')
  await page.getByTitle('智能挑图', { exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '智能挑图' })
  const items = dialog.locator('.cull-item')
  await expect(items).toHaveCount(count + 1)
  await expect(dialog.locator('.cull-detail').first()).toContainText('亮度')
  await capture(page, '07-culling')
  const filter = dialog.getByRole('group', { name: '挑图筛选' })
  await filter.getByRole('button', { name: /^相似组/ }).click()
  await expect(button(dialog, source)).toBeVisible()
  await expect(button(dialog, copy)).toBeVisible()
  await button(dialog, '清空勾选').click()
  await button(dialog, source).click()
  await filter.getByRole('button', { name: /^已勾选/ }).click()
  await expect(items).toHaveCount(1)
  await button(dialog, '收藏勾选（1）').click()
  await expect(dialog).toBeHidden()
  const favorite = (name) =>
    page
      .locator('.fs-item')
      .filter({ has: button(page, name) })
      .locator('.fs-favorite')
  await expect(favorite(source)).toHaveAttribute('aria-pressed', 'true')
  await expect(favorite(copy)).toHaveAttribute('aria-pressed', 'false')
  await button(page, source).dblclick()
  await expect(page.locator('.isv-meta')).toContainText(source)
  await expect(page.getByText('已保存到本机', { exact: true })).toBeVisible()
}

const app = await _electron.launch({
  executablePath,
  cwd: root,
  args: ['--user-data-dir=' + profile],
  artifactsDir: work,
  timeout: 45_000,
})
let page
const errors = []
let passed = false
try {
  const info = await app.evaluate(({ app }) => ({
    packaged: app.isPackaged,
    profile: app.getPath('userData'),
  }))
  assert.equal(info.packaged, true)
  assert.equal(relative(await realpath(profile), await realpath(info.profile)), '', '未使用隔离测试库')
  page = await app.firstWindow({ timeout: 30_000 })
  page.setDefaultTimeout(15_000)
  page.on('pageerror', (error) => errors.push(error.message))
  await page.setViewportSize({ width: 1440, height: 900 })
  await acceptAgreement(page, app)
  await openTestProject(page)
  await expect(photo(page)).toBeVisible()
  for (const step of [openHome, curveAndMask, editLayer, galleryAndCopy]) {
    await step(page)
    console.log(step.name, '通过')
    assert.deepEqual(errors, [], '渲染进程出现异常')
  }
  passed = true
} catch (err) {
  if (page && !page.isClosed())
    await page.screenshot({ path: join(work, 'failure.png'), scale: 'css' }).catch(() => {})
  if (errors.length) console.error(errors)
  throw err
} finally {
  if (passed) await app.close()
  else await app.evaluate(({ app }) => app.exit(1)).catch(() => {})
}
