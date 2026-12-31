import { test, expect, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { PNG } from 'pngjs'
import { encodeRgb16 } from '../../src/engine/precision/encode'

test.use({ launchOptions: { executablePath: process.env.IMAGESTRIDE_TEST_CHROMIUM }, viewport: { width: 1440, height: 900 } })
const width = 961, height = 637
const url = 'https://liquify.invalid/'
const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')

async function gesture(page: Page, shift: number) {
  const preview = page.locator('.isv-photo canvas')
  const box = (await preview.boundingBox())!
  const x = box.x + box.width * .42, y = box.y + box.height * shift
  await page.mouse.move(x, y)
  await page.mouse.down()
  try {
    for (let i = 1; i <= 8; i++) {
      await page.mouse.move(x + 12 * i, y + 3 * i)
      await page.waitForTimeout(80)
    }
  } finally { await page.mouse.up() }
}

for (const depth of [8,16]) test('手动液化实际画布与导出、撤回重做一致 · ' + depth, async ({ browser }) => {
  test.setTimeout(120_000)
  const samples = Uint16Array.from({ length: width * height * 3 }, (_, i) => (i * 173 + (i >>> 5) * 531) & 65535)
  const rgba = Buffer.alloc(width * height * 4)
  for (let p = 0; p < width * height; p++) {
    for (let k = 0; k < 3; k++) rgba[p * 4 + k] = samples[p * 3 + k] / 257
    rgba[p * 4 + 3] = 255
  }
  const file = depth === 8 ? PNG.sync.write({ width, height, data: rgba } as PNG) :
    Buffer.from(await encodeRgb16({ width, height, data: samples }, 'png').arrayBuffer())
  async function run(enabled: boolean) {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, acceptDownloads: true })
    const failures: string[] = []
    page.on('pageerror', error => failures.push(error.message))
    // A browser has no desktop memory API. Inject the explicit effect
    // allowance only into the same worker messages emitted by the editor,
    // to exercise both conditions without changing the UI or source.
    await page.addInitScript(enabled => {
      const stats = { hits: 0, retained: 0 }
      Object.assign(window, { liquifyStats: stats })
      const send = Worker.prototype.postMessage
      Worker.prototype.postMessage = function(message, ...rest) {
        if (message?.draft && message.shape && message.edit?.warps?.length) {
          message = { ...message, liquifyBudget: enabled && !message.input ? 192 * 1024 ** 2 : 0 }
          if (enabled && !message.input) this.addEventListener('message', event => {
            if (event.data.image instanceof ImageBitmap && event.data.liquify !== false) stats.hits++
          }, { once: true })
        }
        if (message?.edit && 'base' in message && 'draft' in message && !('input' in message)) {
          Reflect.apply(send, this, [{ effects: enabled ? 192 * 1024 ** 2 : 0 }])
          if (enabled && message.edit?.warps?.length) this.addEventListener('message', event => {
            stats.retained = Math.max(stats.retained, event.data.retained ?? 0)
          }, { once: true })
        }
        return Reflect.apply(send, this, [message, ...rest])
      }
    }, enabled)
    await page.route(url, route => route.fulfill({ contentType: 'text/html', path: 'dist/index.html' }))
    await page.goto(url)
    const preview = page.locator('.isv-photo canvas')
    await expect(preview).toBeVisible()
    await page.locator('input[type=file][accept*="image/avif"]').first().setInputFiles({
      name: 'liquify-' + depth + '.png', mimeType: 'image/png', buffer: file,
    })
    await expect(preview).toHaveJSProperty('width', width)
    const status = page.locator('.isv-meta .isv-precision')
    if (depth === 16) {
      await expect(status).toHaveAttribute('title', /高精度|High precision/)
      await expect(status).toHaveAttribute('aria-busy', 'false')
    }
    const canvasHash = () => preview.evaluate(async (c: HTMLCanvasElement) => {
      const bytes = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data
      return [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes.buffer as ArrayBuffer))]
        .map(value => value.toString(16).padStart(2, '0')).join('')
    })
    const ready = async () => {
      if (depth === 16) await expect(status).toHaveAttribute('aria-busy', 'false')
      await page.waitForTimeout(200)
    }
    try {
      await page.getByText('液化', { exact: true }).click()
      const original = await canvasHash()
      await gesture(page, .38)
      await ready()
      const first = await canvasHash()
      expect(first).not.toBe(original)
      await gesture(page, .58)
      await ready()
      const second = await canvasHash()
      expect(second).not.toBe(first)
      await page.keyboard.press('Control+z')
      await ready()
      expect(await canvasHash()).toBe(first)
      await page.keyboard.press('Control+y')
      await ready()
      expect(await canvasHash()).toBe(second)
      const stats = await page.evaluate(() => (window as any).liquifyStats as { hits: number; retained: number })
      if (enabled) {
        if (depth === 8) expect(stats.hits).toBeGreaterThan(0)
        else expect(stats.retained).toBe(2 * width * height * 6)
      }
      await page.keyboard.press('Control+e')
      const dialog = page.locator('.ex-dialog')
      await dialog.getByRole('button', { name: 'PNG', exact: true }).click()
      const event = page.waitForEvent('download')
      await dialog.getByRole('button', { name: '导出 1 张', exact: true }).click()
      const png = await readFile(await (await event).path())
      expect(PNG.sync.read(png).depth).toBe(depth)
      expect(failures).toEqual([])
      return { original, first, second, png: digest(png) }
    } finally { await page.close() }
  }
  const baseline = await run(false)
  expect(await run(true)).toEqual(baseline)
})
