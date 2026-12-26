// Check locally generated comparison pages in a fresh offline browser.
// node tests/desktop/check-reports.mjs release/0.7.0/comparisons 30
import assert from 'node:assert/strict'
import { realpath, mkdtemp } from 'node:fs/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { relative, join, sep } from 'node:path'
import { chromium, expect } from '@playwright/test'

const root = await realpath(fileURLToPath(new URL('../../', import.meta.url)))
const dir = await realpath(process.argv[2])
const path = relative(root, dir)
assert.ok(['release', '.local'].some((name) => path.startsWith(name + sep)))
const shots = await mkdtemp(join(root, '.local', 'reports-'))
console.log('对照页截图', shots)
const browser = await chromium.launch({ channel: 'msedge' })
try {
  const context = await browser.newContext({
    offline: true,
    viewport: { width: 1536, height: 924 },
    serviceWorkers: 'block',
  })
  const attempts = [],
    errors = []
  await context.route(/^https?:/, (route) => {
    attempts.push(route.request().url())
    return route.abort()
  })
  const page = await context.newPage()
  page.on('pageerror', (e) => errors.push(e.message))
  await page.goto(pathToFileURL(join(dir, 'index.html')).href)
  const tabs = page.locator('nav a')
  const count = await tabs.count()
  assert.ok(count > 0)
  if (process.argv[3]) assert.equal(count, Number(process.argv[3]))
  const keys = await tabs.evaluateAll((links) => links.map((a) => a.getAttribute('href').slice(1)))
  for (const key of keys) assert.match(key, /^[a-z]+(?:-[a-z]+)*$/)
  assert.equal(new Set(keys).size, count)
  const newGroups = [
    'whole',
    'garment',
    'region',
    'exposure',
    'under',
    'series',
    'preserve',
    'composition',
    'fringe',
    'precision',
    'layers',
    'wardrobe',
    'harmonize',
    'repair',
    'portrait-finish',
    'presets',
  ].filter((key) => keys.includes(key))
  assert.deepEqual(keys.slice(0, newGroups.length), newGroups)
  // Legacy offline reports have only the tab strip. For the new navigator
  // verify the narrow layout and both directions before desktop captures.
  const jump = page.locator('#jump')
  const picker = (await jump.count()) === 1
  if (newGroups.length) assert.ok(picker)
  if (picker) {
    assert.deepEqual(await jump.locator('option').evaluateAll((entries) => entries.map((e) => e.value)), keys)
    const previous = page.locator('#prev')
    const next = page.locator('#next')
    const selected = async (index) => {
      await expect(tabs.nth(index)).toHaveAttribute('aria-current', 'true')
      await expect(tabs.nth(index)).toBeInViewport({ ratio: 0.98 })
      await expect(jump).toHaveValue(keys[index])
      await expect(page.locator('#open')).toHaveAttribute('href', keys[index] + '.html')
      await expect(page.locator('iframe')).toHaveAttribute('src', keys[index] + '.html')
      const view = await (await page.locator('iframe').elementHandle()).contentFrame()
      await view.waitForURL(pathToFileURL(join(dir, keys[index] + '.html')).href, { waitUntil: 'load' })
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
    }
    await page.setViewportSize({ width: 390, height: 844 })
    await selected(0)
    if (count > 1) {
      await expect(page.locator('.directory')).toBeVisible()
      await expect(previous).toBeDisabled()
      await next.click()
      await selected(1)
      await jump.selectOption(keys.at(-1))
      await selected(count - 1)
      await expect(next).toBeDisabled()
      await previous.click()
      await selected(count - 2)
      await jump.selectOption(keys[0])
      await selected(0)
    }
    await page.setViewportSize({ width: 1536, height: 924 })
  }
  for (let i = 0; i < count; i++) {
    const tab = tabs.nth(i)
    const key = keys[i]
    await tab.click()
    await expect(tab).toHaveAttribute('aria-current', 'true')
    await expect(page.locator('#open')).toHaveAttribute('href', key + '.html')
    if (picker) await expect(jump).toHaveValue(key)
    const frame = await (await page.locator('iframe').elementHandle()).contentFrame()
    await frame.waitForURL(pathToFileURL(join(dir, key + '.html')).href, { waitUntil: 'load' })
    await frame.waitForFunction(
      () => document.body.innerText.length > 50 && document.querySelector('canvas,img,svg'),
    )
    await frame.evaluate(async () => {
      await Promise.all([...document.images].filter((img) => img.src).map((img) => img.decode()))
      await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
    })
    const report = await frame.evaluate(() => ({
      title: document.title,
      overflow: document.documentElement.scrollWidth - innerWidth,
      broken: [...document.images].filter((img) => img.src && !img.naturalWidth).length,
    }))
    console.log(key, report.title)
    assert.ok(report.overflow <= 1, key + ' 的内容超过可用宽度')
    assert.equal(report.broken, 0)
    await page.screenshot({ path: join(shots, key + '.png') })
    if (key === 'region') {
      const samples = frame.locator('#tabs button')
      await expect(samples).toHaveCount(3)
      for (let n = 0; n < 3; n++) {
        await samples.nth(n).click()
        await expect(samples.nth(n)).toHaveAttribute('aria-pressed', 'true')
        await frame.locator('#show').selectOption('export')
        await frame.locator('#outline').check()
        await expect(frame.locator('#mask')).toBeVisible()
        if (n) {
          await frame.locator('#clean').check()
          await expect(frame.locator('#left')).toHaveText('未加缺陷')
        }
        await frame.locator('#show').selectOption('patch')
        await expect(frame.locator('#split')).toBeDisabled()
        await expect(frame.locator('#first')).toBeHidden()
        await frame.locator('#show').selectOption('result')
        await expect(frame.locator('#split')).toBeEnabled()
        await frame.evaluate(async () => Promise.all([...document.images].map((image) => image.decode())))
      }
    }
    if (key === 'layers') {
      const body = frame.locator('body')
      await expect(body).toHaveAttribute('data-bg', 'grid')
      await expect(frame.locator('.preview img:visible')).toHaveCount(3)
      for (const mode of ['dark', 'light', 'photo', 'grid']) {
        const button = frame.locator('[data-mode="' + mode + '"]')
        await button.click()
        await expect(button).toHaveAttribute('aria-pressed', 'true')
        await expect(body).toHaveAttribute('data-bg', mode)
        if (mode === 'photo')
          assert.match(
            await frame
              .locator('.preview')
              .last()
              .evaluate((el) => getComputedStyle(el).backgroundImage),
            /^url\("data:image\/png;base64,/,
          )
      }
      await frame.locator('#input').click()
      await expect(frame.locator('#shirt')).toBeVisible()
      await expect(frame.locator('#photo')).toBeHidden()
      await frame.locator('#input').click()
      await expect(frame.locator('#photo')).toBeVisible()
    }
    if ((await frame.locator('#modes').count()) && (await frame.locator('#pick').count())) {
      await frame.getByRole('button', { name: '滑动对比', exact: true }).click()
      const last = frame.locator('#pick button').last()
      await last.click()
      await expect(last).toHaveAttribute('aria-pressed', 'true')
      await frame.locator('#in').click()
      await frame.getByRole('button', { name: '三栏对比', exact: true }).click()
      await expect(frame.locator('body')).toHaveAttribute('data-mode', 'columns')
    }
  }
  assert.deepEqual(errors, [])
  assert.deepEqual(attempts, [])
  console.log(count + ' 份报告可离线浏览，未请求网络资源')
} finally {
  await browser.close()
}
