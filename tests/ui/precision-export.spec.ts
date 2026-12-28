import { test, expect, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { PNG } from 'pngjs'
import { decodeOwnTiff, encodeRgb16, outputSrgbIcc } from '../../src/engine/precision/encode'

test.use({ launchOptions: { executablePath: process.env.IMAGESTRIDE_TEST_CHROMIUM } })

const width = 301, height = 97
const data = Uint16Array.from({ length: width * height * 3 }, (_, i) => i)
const source = encodeRgb16({ width, height, data }, 'png')

async function open(page: Page, original: Blob) {
  // A synthetic, offline origin exercises the bundled worker and IndexedDB
  // even on managed Chromium installations that prohibit file:// navigation.
  const url = 'https://imagestride.invalid/'
  await page.route(url, (route) => route.fulfill({ contentType: 'text/html', path: 'dist/index.html' }))
  await page.goto(url)
  await expect(page.locator('.isv-photo canvas')).toBeVisible()
  await page.locator('input[type=file][accept*="image/avif"]').first().setInputFiles({
    name: 'ramp.png', mimeType: 'image/png', buffer: Buffer.from(await original.arrayBuffer()),
  })
  await expect(page.locator('.fs-item[data-current=true] .fs-photo')).toHaveAccessibleName('ramp.png')
  await page.keyboard.press('Control+e')
  const dialog = page.locator('.ex-dialog')
  await expect(dialog).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'TIFF' })).toHaveCount(0)
  await dialog.locator('.ex-precision summary').click()
  await dialog.getByRole('checkbox', { name: /高精度处理|High-precision processing/ }).check()
  return dialog
}

for (const format of ['TIFF', 'PNG', 'JPEG']) {
  test('高级输出 · ' + format + ' 预览、100% 检查和实际下载', async ({ page }) => {
    const dialog = await open(page, source)
    const click = (name: string) => dialog.getByRole('button', { name, exact: true }).click()
    await click(format)
    if (format === 'JPEG') {
      await dialog.getByRole('checkbox', { name: '限制文件大小' }).check()
      await click('试算本张')
    } else await click('预览本张')
    await expect(dialog.locator('.ex-precision-status')).toContainText(/CPU FP32|WebGPU/)
    await click('放大检查')
    const inspector = page.locator('.ep-dialog')
    await expect(inspector.locator('.ep-spec')).toContainText(format)
    await inspector.getByRole('button', { name: '100%', exact: true }).click()
    await expect(inspector.locator('canvas')).toHaveAttribute('data-actual', 'true')
    await page.keyboard.press('Escape')
    const download = page.waitForEvent('download')
    await click('导出 1 张')
    const result = await download
    expect(result.suggestedFilename()).toMatch(new RegExp('\\.' + (format === 'JPEG' ? 'jpg' : format.toLowerCase()) + '$'))
    const bytes = await readFile(await result.path())
    if (format === 'TIFF') {
      const pixels = decodeOwnTiff(new Uint8Array(bytes).buffer)
      expect(pixels.data.every((v, i) => v === data[i])).toBe(true)
    } else if (format === 'PNG') {
      const file = PNG.sync.read(bytes, { skipRescale: true })
      expect(file.depth).toBe(16)
      expect(file.data.every((v: number, i: number) =>
        i % 4 === 3 || v === data[i - Math.floor(i / 4)])).toBe(true)
    } else {
      expect(bytes.readUInt16BE(0)).toBe(0xffd8)
      expect(bytes.indexOf(outputSrgbIcc)).toBeGreaterThan(0)
      expect(bytes.length).toBeLessThanOrEqual(2 * 1024 ** 2)
    }
  })
}

test('8-bit originals are never promoted and the English dialog explains standard export', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('imagestride.language', 'en-US'))
  const bytes = PNG.sync.write({ width: 21, height: 11, data: Buffer.alloc(21 * 11 * 4, 255) })
  const dialog = await open(page, new Blob([new Uint8Array(bytes)]))
  await dialog.getByRole('button', { name: 'TIFF', exact: true }).click()
  await dialog.locator('.ex-look-try').click()
  await expect(dialog.getByRole('alert')).toContainText('16-bit sRGB PNG')
  await expect(dialog.locator('.ex-proof-open')).toHaveCount(0)
  await dialog.getByRole('checkbox', { name: 'High-precision processing' }).uncheck()
  await expect(dialog.getByRole('button', { name: 'PNG', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await dialog.locator('.ex-look-try').click()
  await expect(dialog.locator('.ex-proof-open')).toBeVisible()
})

test('transparent selection rejects a saved high-depth plan without silently downgrading it', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('imagestride.export.v1', JSON.stringify({
      last: { format: 'image/tiff', precision: true, quality: 95, size: 'full', naming: { kind: 'suffix', text: '' } },
    }))
  })
  const url = 'https://imagestride.invalid/'
  await page.route(url, route => route.fulfill({ contentType: 'text/html', path: 'dist/index.html' }))
  await page.goto(url)
  await expect(page.locator('.isv-photo canvas')).toBeVisible()
  const bytes = PNG.sync.write({ width: 21, height: 11, data: Buffer.alloc(21 * 11 * 4, 123) })
  await page.locator('input[type=file][accept*="image/avif"]').first().setInputFiles({
    name: 'transparent.png', mimeType: 'image/png', buffer: bytes,
  })
  await expect(page.locator('.fs-item[data-current=true] .fs-photo')).toHaveAccessibleName('transparent.png')
  await page.keyboard.press('Control+e')
  const dialog = page.locator('.ex-dialog')
  await dialog.getByRole('button', { name: '沿用上次' }).click()
  await expect(dialog).toContainText('高精度方案不支持透明区域')
  await dialog.locator('.ex-precision summary').click()
  await expect(dialog.getByRole('checkbox', { name: '高精度处理' })).toBeDisabled()
  await expect(dialog.getByRole('button', { name: 'PNG', exact: true })).toHaveAttribute('aria-pressed', 'true')
})

test('offline help search and outline link to the actual precision entry and limitations', async ({ page }) => {
  const root = 'https://help.invalid/'
  await page.route(root + '**', route => {
    const name = new URL(route.request().url()).pathname.slice(1)
    if (!/^[\w-]+\.(html|js|css|png)$/.test(name)) return route.abort()
    return route.fulfill({ path: 'public/help/' + name })
  })
  await page.goto(root + 'index.html')
  const search = page.getByRole('combobox', { name: '搜索帮助文档' })
  await search.fill('TIFF WebGPU')
  await search.press('Enter')
  const article = page.locator('#export')
  await expect(article).toBeVisible()
  await expect(article).toContainText('高精度处理')
  await expect(article).toContainText('CPU FP32')
  await expect(article).toContainText('线性 RAW 不自动提亮')
  await expect(article).toContainText('原生线性解码不可用')
  await expect(article).toContainText('不兼容')
  await page.locator('#outline a[href="#precision-export"]').click()
  await expect(page.locator('#precision-export')).toBeInViewport()
  await expect(page.locator('a[href="#precision-export"]')).not.toHaveCount(0)
})
