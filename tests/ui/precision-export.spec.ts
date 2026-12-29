import { test, expect, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { crc32 } from 'node:zlib'
import { PNG } from 'pngjs'
import { decodeOwnTiff, encodeRgb16, outputSrgbIcc } from '../../src/engine/precision/encode'

test.use({ launchOptions: { executablePath: process.env.IMAGESTRIDE_TEST_CHROMIUM } })

const width = 301, height = 97
const data = Uint16Array.from({ length: width * height * 3 }, (_, i) => i)
const source = encodeRgb16({ width, height, data }, 'png')

async function open(page: Page, original: Blob, adjust?: () => Promise<void>, requirePrecision = true) {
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
  await adjust?.()
  await page.keyboard.press('Control+e')
  const dialog = page.locator('.ex-dialog')
  await expect(dialog).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'TIFF' })).toHaveCount(0)
  if (!requirePrecision) return dialog
  await dialog.locator('.ex-precision summary').click()
  await dialog.getByRole('checkbox', { name: /高精度处理|High-precision processing/ }).check()
  return dialog
}

test('新导入 16 位 PNG 默认高精度预览与导出，不必展开高级输出', async ({ page }) => {
  const dialog = await open(page, source, undefined, false)
  await expect(dialog.locator('.ex-precision summary')).toContainText('自动选择精度')
  await dialog.getByRole('button', { name: 'PNG', exact: true }).click()
  await dialog.getByRole('button', { name: '预览本张', exact: true }).click()
  await expect(dialog.locator('.ex-precision-status')).toContainText(/(CPU FP32|WebGPU).*16 位 sRGB/)
  await expect(dialog.locator('.ex-precision')).not.toHaveAttribute('open')
  const download = page.waitForEvent('download')
  await dialog.getByRole('button', { name: '导出 1 张', exact: true }).click()
  const file = PNG.sync.read(await readFile(await (await download).path()), { skipRescale: true })
  expect(file.depth).toBe(16)
  expect(file.data.every((v: number, i: number) =>
    i % 4 === 3 || v === data[i - Math.floor(i / 4)])).toBe(true)
  await expect(dialog.locator('.ex-precision-status')).toContainText('16 位 sRGB')
})

test('automatic JPEG delivery reports the backend and embeds sRGB even without a proof', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('imagestride.language', 'en-US'))
  const dialog = await open(page, source, undefined, false)
  await expect(dialog.locator('.ex-precision summary')).toContainText('Automatic precision')
  const download = page.waitForEvent('download')
  await dialog.getByRole('button', { name: 'Export 1 photo', exact: true }).click()
  const bytes = await readFile(await (await download).path())
  expect(bytes.readUInt16BE(0)).toBe(0xffd8)
  expect(bytes.indexOf(outputSrgbIcc)).toBeGreaterThan(0)
  await expect(dialog.locator('.ex-precision-status')).toContainText(/(CPU FP32|WebGPU).*8-bit sRGB/)
})

test('unsupported PNG transfer switches to standard rendering, with a tagged JPEG within budget', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('imagestride.language', 'en-US'))
  // Replace iCCP with a valid linear gAMA. Browser decoding supports it,
  // but the precision PNG reader must not interpret linear samples as sRGB.
  const first = Buffer.from(await source.slice(33, 41).arrayBuffer())
  expect(first.toString('ascii', 4)).toBe('iCCP')
  const gamma = Buffer.alloc(16)
  gamma.writeUInt32BE(4)
  gamma.write('gAMA', 4)
  gamma.writeUInt32BE(100000, 8)
  gamma.writeUInt32BE(crc32(gamma.subarray(4, 12)), 12)
  const linear = new Blob([source.slice(0, 33), gamma, source.slice(45 + first.readUInt32BE())])
  const dialog = await open(page, linear, undefined, false)
  await dialog.getByRole('checkbox', { name: 'Limit file size' }).check()
  await dialog.locator('.ex-target select').selectOption('KiB')
  await dialog.getByLabel('File limit per photo').fill('4')
  await dialog.getByRole('button', { name: 'Estimate photo' }).click()
  await expect(dialog.locator('.ex-fallback')).toContainText('Switched to standard export · 8-bit · Unsupported PNG color profile')
  const download = page.waitForEvent('download')
  await dialog.getByRole('button', { name: 'Export 1 photo', exact: true }).click()
  const bytes = await readFile(await (await download).path())
  expect(bytes.indexOf(outputSrgbIcc)).toBeGreaterThan(0)
  expect(bytes.length).toBeLessThanOrEqual(4096)
  await expect(dialog.locator('.ex-fallback')).toContainText('Unsupported PNG color profile')
})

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

test('后调色 · 可选颜色以原始 16 位红色计算相对调整并保留细节', async ({ page }) => {
  const width = 512, height = 64
  const ramp = Uint16Array.from({ length: width * height * 3 }, (_, i) => i % 3 ? 0 : i / 3 + 100)
  const dialog = await open(page, encodeRgb16({ width, height, data: ramp }, 'png'), async () => {
    await page.locator('.panel-rail').getByRole('button', { name: '后调色', exact: true }).click()
    const panel = page.locator('.fin-panel')
    await panel.getByRole('button', { name: '可选颜色', exact: true }).click()
    const field = panel.getByLabel('可选颜色 红色 青色数值', { exact: true })
    await field.fill('50')
    await field.press('Enter')
    await expect(panel.getByRole('slider', { name: '可选颜色 红色 青色', exact: true })).toHaveValue('50')
  })
  const click = (name: string) => dialog.getByRole('button', { name, exact: true }).click()
  await click('TIFF')
  await click('预览本张')
  await expect(dialog.locator('.ex-precision-status')).toContainText('CPU FP32')
  const download = page.waitForEvent('download')
  await click('导出 1 张')
  const output = await readFile(await (await download).path())
  const { data } = decodeOwnTiff(new Uint8Array(output).buffer)
  // For pure red the range weight is red itself. In relative mode the
  // channel has exactly that much room available for a cyan adjustment.
  expect(data.every((v, i) =>
    Math.abs(v - Math.round(ramp[i] * (1 - 0.5 * ramp[i] / 65535))) <= 1)).toBe(true)
  expect(new Set(data).size).toBeGreaterThan(24000)
})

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

test('文字图层只影响覆盖区域，未覆盖的 PNG16 渐变逐码保留', async ({ page }) => {
  // Center a solid glyph over the 1024px overlay boundary. Its coverage
  // must not acquire a stripe, even though the shadow spans both tiles.
  const width = 2048, height = 241
  const data = Uint16Array.from({ length: width * height * 3 }, (_, i) => (i * 19) & 32767)
  const dialog = await open(page, encodeRgb16({ width, height, data }, 'png'), async () => {
    await page.locator('.panel-rail').getByRole('button', { name: '图层', exact: true }).click()
    const panel = page.locator('.cr-layers')
    await panel.getByRole('button', { name: '添加文字', exact: true }).click()
    const field = panel.getByLabel('图层文字')
    await field.fill('█')
    await field.press('Control+Enter')
  })
  await dialog.getByRole('button', { name: 'PNG', exact: true }).click()
  await dialog.getByRole('button', { name: '预览本张', exact: true }).click()
  await expect(dialog.locator('.ex-precision-status')).toContainText('16 位')
  await expect(dialog.locator('.ex-precision-status')).toContainText('含 8 位局部素材或修饰图')
  await expect(dialog.locator('.ex-fallback')).toHaveCount(0)
  const download = page.waitForEvent('download')
  await dialog.getByRole('button', { name: '导出 1 张', exact: true }).click()
  const output = PNG.sync.read(await readFile(await (await download).path()), { skipRescale: true })
  expect(output.depth).toBe(16)
  let changed = 0, outside = 0
  for (let i = 0, j = 0; i < output.data.length; i++) {
    if (i % 4 === 3) continue
    const x = (i >> 2) % width
    if (output.data[i] !== data[j++]) {
      changed++
      if (x < width * .2 || x > width * .8) outside++
    }
  }
  expect(changed).toBeGreaterThan(100)
  expect(outside).toBe(0)
  const seam = (Math.floor(height / 2) * width + 1024) * 4
  expect([...output.data.slice(seam - 16, seam + 16)]).toEqual(new Array(32).fill(65535))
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
  const find = async (terms: string, id: string) => {
    await search.fill(terms)
    await search.press('Enter')
    await expect(page.locator('article:visible')).toHaveId(id)
  }
  const jump = async (id: string) => {
    await page.locator('#outline a[href="#' + id + '"]').click()
    await expect(page.locator('#' + id)).toBeInViewport()
  }
  await find('自动选择精度 TIFF', 'export')
  await jump('precision-export')
  const article = page.locator('#export')
  for (const phrase of [
    '高精度处理 · 不允许回退', '精度回退', '线性 RAW 不自动提亮', 'CPU FP32',
    '后调色可由 CPU 处理', '羽化为 0 时转 CPU', '蒙版笔刷', '手动液化', '不透明原背景可保留液化保护和冻结区域',
    '含 8 位局部素材或修饰图', 'AI 降噪限长边 12000 像素', '经典亮度和颜色降噪',
    'RGB16 原图缓冲上限为 576 MiB', '输出、解码和暂存另占内存',
  ]) await expect(article).toContainText(phrase)
  await article.locator('a[href="#precision-preview"]').click()
  const tools = page.locator('#tools')
  await expect(tools).toBeVisible()
  await expect(page.locator('#precision-preview')).toBeInViewport()
  await expect(tools).toContainText('悬停在状态区的照片尺寸')
  await expect(tools).toContainText('放大停稳后可能需要重新解码')
  await expect(tools).toContainText('实际占用的物理像素')
  await expect(tools).toContainText('扩大窗口后如果高精度 RAW 底片仍在内存中')
  await expect(tools).toContainText('2048 或 3072')
  await tools.locator('a[href="#precision-settings"]').click()
  await expect(page.locator('#precision-settings')).toBeInViewport()
  await expect(page.locator('#settings')).toContainText('设置 → 高级设置 → 高级 · 图像处理精度')
  await find('Automatic precision WebGPU', 'export')
  await jump('precision-english')
  const english = article.locator('[lang=en]')
  for (const phrase of [
    'Settings → Advanced settings → Advanced · Image precision', 'Hover over the photo dimensions',
    'Detail · Denoise', '100% view', '8-bit assets', 'Inspect Original', 'Advanced output → High-precision processing · No fallback',
    '16-bit PNG or 8-bit JPEG', 'Precision fallback', '576 MiB RGB16',
  ]) await expect(english).toContainText(phrase)
  await find('原片检查 2048 3072', 'tools')
  await jump('precision-preview')
  await find('RW2 12008', 'raw')
  await expect(page.locator('#raw')).toContainText('16 GiB 内存的 Linux 云端环境')
})
