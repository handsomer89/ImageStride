import { test, expect, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { PNG } from 'pngjs'
import { encodeRgb16 } from '../../src/engine/precision/encode'

test.use({ launchOptions: { executablePath: process.env.IMAGESTRIDE_TEST_CHROMIUM } })

const width = 367, height = 205
const data = Uint16Array.from({ length: 3 * width * height }, (_, i) => (151 * i) & 65535)

async function open(page: Page) {
  const url = 'https://workspace.invalid/'
  await page.route(url, route => route.fulfill({ contentType: 'text/html', path: 'dist/index.html' }))
  await page.goto(url)
  await expect(page.locator('.isv-photo canvas')).toBeVisible()
  const source = encodeRgb16({ width, height, data }, 'png')
  await page.locator('input[type=file][accept*="image/avif"]').first().setInputFiles({
    name: 'rgb16.png', mimeType: 'image/png', buffer: Buffer.from(await source.arrayBuffer()),
  })
  const status = page.locator('.isv-meta .isv-precision')
  await expect(status).toHaveAttribute('title', /高精度|High precision/)
  await expect(status).toHaveAttribute('aria-busy', 'false')
  await status.focus()
  await expect(status).toBeFocused()
  await expect(status).toHaveAccessibleName(/高精度|High precision/)
  await status.blur()
  return status
}

test('新 PNG16 自动调色后，工作区像素与导出 PNG16 的最终 8 位显示一致', async ({ page }) => {
  const status = await open(page)
  const group = page.getByRole('button', { name: '光影', exact: true })
  if (await group.getAttribute('aria-expanded') === 'false') await group.click()
  const exposure = page.getByLabel('曝光数值', { exact: true })
  await exposure.fill('-0.55')
  await exposure.press('Enter')
  await expect(page.getByRole('slider', { name: '曝光', exact: true })).toHaveValue('-0.55')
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
  expect(image.data.some((v, i) => i % 4 !== 3 && Math.abs(v - data[i - Math.floor(i / 4)]) > 1000)).toBe(true)
  expect(pixels.every((v, i) => v === Math.round(image.data[i] / 257))).toBe(true)
})

test('automatic precision preference switches live, persists locally and leaves legacy edits alone', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('imagestride.language', 'en-US'))
  const status = await open(page)
  const toggle = async () => {
    await page.locator('.is-settings').click()
    const settings = page.locator('.is-preferences')
    await settings.getByText('Advanced · Image precision', { exact: true }).click()
    await settings.getByRole('checkbox', { name: 'Automatic precision', exact: true }).click()
    await page.keyboard.press('Escape')
  }
  await toggle()
  await expect(status).toHaveAttribute('title', 'Standard · Automatic precision off')
  await page.reload()
  await expect(status).toHaveAttribute('title', 'Standard · Automatic precision off')
  await toggle()
  await expect(status).toHaveAttribute('title', /High precision/)
  // Simulate a pre-upgrade project using its actual IndexedDB snapshot.
  await page.evaluate(() => new Promise<void>((resolve, reject) => {
    const request = indexedDB.open('ImageStride-local', 1)
    request.onsuccess = () => {
      const tx = request.result.transaction('assets', 'readwrite')
      const store = tx.objectStore('assets')
      const item = store.get('library-v1')
      item.onsuccess = () => {
        const lib = item.result
        for (const project of lib.projects)
          for (const photo of project.photos) delete photo.precisionSource
        store.put(lib, 'library-v1')
      }
      tx.oncomplete = () => resolve()
      tx.onabort = () => reject(tx.error)
    }
  }))
  await page.reload()
  await expect(page.locator('.isv-meta')).toContainText('rgb16.png')
  await expect(status).toHaveCount(0)
  await page.keyboard.press('Control+e')
  const dialog = page.locator('.ex-dialog')
  await expect(dialog.locator('.ex-precision summary')).not.toContainText('Automatic precision')
  await dialog.getByRole('button', { name: 'PNG', exact: true }).click()
  const event = page.waitForEvent('download')
  await dialog.getByRole('button', { name: 'Export 1 photo', exact: true }).click()
  expect(PNG.sync.read(await readFile(await (await event).path())).depth).toBe(8)
})
