import { test, expect, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { PNG } from 'pngjs'
import { encodeRgb16 } from '../../src/engine/precision/encode'

test.use({ launchOptions: { executablePath: process.env.IMAGESTRIDE_TEST_CHROMIUM } })

async function openLuma(page: Page, buffer?: Buffer) {
  const url = 'https://curves.invalid/'
  await page.route(url, route => route.fulfill({ contentType: 'text/html;charset=UTF-8', path: 'dist/index.html' }))
  await page.goto(url)
  await expect(page.locator('.isv-photo canvas')).toBeVisible()
  if (buffer) {
    await page.locator('input[type=file][accept*="image/avif"]').first().setInputFiles({
      name: 'luma.png', mimeType: 'image/png', buffer,
    })
    await expect(page.locator('.isv-meta')).toContainText('luma.png')
  }
  const rail = page.locator('.panel-rail button[data-panel="曲线"]')
  await rail.click()
  const panel = page.locator('.cv-panel')
  const channels = panel.locator('.cv-channels button')
  await expect(channels).toHaveText(['RGB', '明度', '红', '绿', '蓝'])
  await expect(channels.first()).toHaveAttribute('aria-pressed', 'true')
  await channels.nth(1).click()
  const histogram = panel.getByRole('img', { name: '明度直方图 · 当前预览' })
  await expect(histogram).toBeVisible()
  await expect(rail).toHaveAttribute('data-adjusted', 'false')
  return { rail, panel, channels, histogram }
}

test('明度曲线沿用拖动、数值、键盘与历史，保存重开后可按通道或全部重置', async ({ page }) => {
  const { rail, panel, channels, histogram } = await openLuma(page)
  const plot = panel.locator('.cv-plot svg')
  const output = panel.getByLabel('曲线输出')
  const initial = await histogram.getAttribute('d')
  await panel.getByRole('button', { name: '对比', exact: true }).click()
  await expect(rail).toHaveAttribute('data-adjusted', 'true')
  await expect(histogram).not.toHaveAttribute('d', initial!)
  const before = await histogram.getAttribute('d')
  const middle = (await plot.locator('circle').nth(2).boundingBox())!
  const x = middle.x + middle.width / 2, y = middle.y + middle.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x, y - 20, { steps: 5 })
  const dragged = await output.inputValue()
  expect(Number(dragged)).toBeGreaterThan(128)
  await expect(histogram).toHaveAttribute('d', before!)
  await page.mouse.up()
  await expect(histogram).not.toHaveAttribute('d', before!)
  await page.keyboard.press('Control+z')
  await expect(output).toHaveValue('128')
  await page.keyboard.press('Control+y')
  await expect(output).toHaveValue(dragged)
  await output.fill('174')
  await output.press('Enter')
  await plot.press('ArrowUp')
  await expect(output).toHaveValue('175')
  await plot.press('Shift+ArrowDown')
  await expect(output).toHaveValue('165')
  await plot.press('Delete')
  await expect(plot.locator('circle')).toHaveCount(4)

  await channels.first().click()
  await expect(histogram).toHaveCount(0)
  await panel.getByRole('button', { name: '褪色', exact: true }).click()
  await expect(page.getByText('已保存到本机', { exact: true })).toBeVisible()
  await page.reload()
  await expect(rail).toHaveAttribute('data-adjusted', 'true')
  await rail.click()
  await expect(channels.nth(1).locator('b')).toHaveCount(1)
  await channels.nth(1).click()
  await expect(plot.locator('circle')).toHaveCount(4)
  await expect(plot.locator('circle').nth(1)).toHaveAttribute('cx', '64')
  await panel.getByRole('button', { name: '线性', exact: true }).click()
  await expect(plot.locator('circle')).toHaveCount(2)
  await expect(channels.first().locator('b')).toHaveCount(1)
  await expect(channels.nth(1).locator('b')).toHaveCount(0)
  await panel.getByRole('button', { name: '重置全部曲线' }).click()
  await expect(rail).toHaveAttribute('data-adjusted', 'false')
})

test('窄面板的中英文通道顺序一致，直方图按线性亮度编码并统计铺白的透明区域', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 768 })
  const bars = new PNG({ width: 1024, height: 320 })
  bars.data.fill(0)
  for (let i = 0; i < bars.width * bars.height; i++) {
    const band = Math.floor((i % bars.width) / 256)
    if (band === 3) continue
    bars.data[4 * i + band] = bars.data[4 * i + 3] = 255
  }
  const { panel, channels, histogram } = await openLuma(page, PNG.sync.write(bars))
  const peaks = async () => {
    const d = (await histogram.getAttribute('d'))!
    return [...d.matchAll(/L(\d+),([\d.]+)/g)].filter(m => +m[2] < 255).map(m => +m[1])
  }
  await expect.poll(peaks).toEqual([76, 127, 220, 255])
  // A centred square now contains just the blue and green bars.
  await page.getByRole('button', { name: '裁剪', exact: true }).click()
  await page.getByLabel('裁剪比例').selectOption('1:1')
  await page.getByRole('button', { name: '应用', exact: true }).click()
  await expect.poll(peaks).toEqual([76, 220])
  const fits = () => panel.evaluate(el =>
    [el, ...el.querySelectorAll('button,.cv-values,.cv-channels')].every(n => n.scrollWidth <= n.clientWidth + 1))
  expect(await fits()).toBe(true)
  await page.locator('.is-settings').click()
  await page.locator('.is-language select').selectOption('en-US')
  await page.keyboard.press('Escape')
  await expect(channels).toHaveText(['RGB', 'Luma', 'Red', 'Green', 'Blue'])
  await expect(panel.getByRole('img', { name: 'Luma histogram · Current preview' })).toBeVisible()
  await expect(panel.getByLabel('Luma curve points')).toBeVisible()
  await expect(panel.getByRole('button', { name: 'Contrast', exact: true })).toBeVisible()
  expect(await fits()).toBe(true)
})

test('明度曲线保留 PNG16 精度，导出逐像素匹配高精度工作区显示', async ({ page }) => {
  const width = 367, height = 205
  const data = Uint16Array.from({ length: 3 * width * height }, (_, i) => (151 * i) & 65535)
  const source = await encodeRgb16({ width, height, data }, 'png')
  const { panel } = await openLuma(page, Buffer.from(await source.arrayBuffer()))
  await panel.getByRole('button', { name: '对比', exact: true }).click()
  const status = page.locator('.isv-meta .isv-precision')
  await expect(status).toHaveAttribute('title', /高精度/)
  await expect(status).toHaveAttribute('aria-busy', 'false')
  const pixels = await page.locator('.isv-photo canvas').evaluate((c: HTMLCanvasElement) =>
    [...c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data])
  expect(pixels.length).toEqual(width * height * 4)
  await page.keyboard.press('Control+e')
  const dialog = page.locator('.ex-dialog')
  await dialog.getByRole('button', { name: 'PNG', exact: true }).click()
  const event = page.waitForEvent('download')
  await dialog.getByRole('button', { name: '导出 1 张', exact: true }).click()
  const image = PNG.sync.read(await readFile(await (await event).path()), { skipRescale: true })
  expect(image.depth).toBe(16)
  expect(new Set(image.data).size).toBeGreaterThan(10000)
  expect(image.data.some((v, i) => i % 4 !== 3 && Math.abs(v - data[i - Math.floor(i / 4)]) > 1000)).toBe(true)
  expect(pixels.every((v, i) => v === Math.round(image.data[i] / 257))).toBe(true)
})

test('HSL 饱和红色暗部经明度曲线后在工作区和 PNG16 中保留', async ({ page }) => {
  const width = 256, height = 64
  const data = Uint16Array.from({ length: 3 * width * height }, (_, i) => i % 3 ? 0 : (i / 3 % 256) * 257)
  const source = await encodeRgb16({ width, height, data }, 'png')
  const { panel } = await openLuma(page, Buffer.from(await source.arrayBuffer()))
  await panel.getByRole('button', { name: '对比', exact: true }).click()
  await page.locator('.panel-rail button[data-panel="混色"]').click()
  await page.getByLabel('红色', { exact: true }).click()
  for (const [name, value] of [['饱和度数值', '31'], ['明度数值', '-37']]) {
    const input = page.getByLabel(name, { exact: true })
    await input.fill(value)
    await input.press('Enter')
    expect(Number(await input.inputValue())).toBe(Number(value))
  }
  const status = page.locator('.isv-meta .isv-precision')
  await expect(status).toHaveAttribute('title', /高精度/)
  await expect(status).toHaveAttribute('aria-busy', 'false')
  const pixels = await page.locator('.isv-photo canvas').evaluate((c: HTMLCanvasElement) =>
    [...c.getContext('2d')!.getImageData(0, 0, c.width, 1).data])
  // Source red 5, zero G/B previously exposed a tiny negative HSL
  // rounding error at the lower edge of the transfer lookup table.
  expect(pixels.slice(20, 24)).toEqual([3, 0, 0, 255])
  await page.keyboard.press('Control+e')
  const dialog = page.locator('.ex-dialog')
  await dialog.getByRole('button', { name: 'PNG', exact: true }).click()
  const event = page.waitForEvent('download')
  await dialog.getByRole('button', { name: '导出 1 张', exact: true }).click()
  const image = PNG.sync.read(await readFile(await (await event).path()), { skipRescale: true })
  expect(image.depth).toBe(16)
  for (let x = 1; x < width; x++) expect(image.data[4*x]).toBeGreaterThan(0)
  expect(pixels.every((v, i) => v === Math.round(image.data[i] / 257))).toBe(true)
})
