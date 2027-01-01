import { test, expect, type Page } from '@playwright/test'
import { encodeRgb16 } from '../../src/engine/precision/encode'

test.use({
  viewport: { width: 1320, height: 820 },
  deviceScaleFactor: 2,
  launchOptions: { executablePath: process.env.IMAGESTRIDE_TEST_CHROMIUM },
})

async function frame(page: Page) {
  return page.locator('.isv-photo canvas').evaluate((canvas: HTMLCanvasElement) => {
    const rect = canvas.getBoundingClientRect()
    const { width, height } = canvas
    const sample = canvas.getContext('2d')!.getImageData(Math.floor(width / 2), Math.floor(height / 2), 1, 1)
    return {
      width, height, red: sample.data[0],
      physicalWidth: Math.round(rect.width * devicePixelRatio),
      physicalHeight: Math.round(rect.height * devicePixelRatio),
    }
  })
}

function checkResolution(value: Awaited<ReturnType<typeof frame>>) {
  // Integer canvas dimensions can differ by one at a fractional CSS edge.
  expect(value.physicalWidth).toBeGreaterThan(1000)
  expect(value.width + 1).toBeGreaterThanOrEqual(value.physicalWidth)
  expect(value.height + 1).toBeGreaterThanOrEqual(value.physicalHeight)
}

test('PNG16 exposure drag presents new pixels at the physical display resolution before pointer release', async ({ page }) => {
  const url = 'https://preview.invalid/'
  await page.route(url, route => route.fulfill({ contentType: 'text/html', path: 'dist/index.html' }))
  await page.goto(url)
  await expect(page.locator('.isv-photo canvas')).toBeVisible()
  const width = 3000, height = 2000
  const data = new Uint16Array(3 * width * height).fill(0x8080)
  const png = await encodeRgb16({ width, height, data }, 'png')
  await page.locator('input[type=file][accept*="image/avif"]').first().setInputFiles({
    name: 'exposure-dpr.png', mimeType: 'image/png', buffer: Buffer.from(await png.arrayBuffer()),
  })
  const status = page.locator('.isv-meta .isv-precision')
  await expect(status).toHaveAttribute('title', /高精度|High precision/, { timeout: 20_000 })
  await expect(status).toHaveAttribute('aria-busy', 'false', { timeout: 20_000 })
  const group = page.getByRole('button', { name: '光影', exact: true })
  if (await group.getAttribute('aria-expanded') === 'false') await group.click()
  const slider = page.getByRole('slider', { name: '曝光', exact: true })
  await slider.scrollIntoViewIfNeeded()
  const box = await slider.boundingBox()
  if (!box) throw Error('Exposure slider missing')
  const before = await frame(page)
  checkResolution(before)
  const move = (position: number) => page.mouse.move(box.x + box.width * position, box.y + box.height / 2)
  await move(0.5)
  await page.mouse.down()
  let bright
  try {
    // Check two distinct frames while captured. A retained sharp but stale
    // preview (or a delayed render after mouseup) must not pass this test.
    await move(0.4)
    await expect.poll(async () => (await frame(page)).red, { timeout: 10_000 }).toBeLessThan(before.red - 15)
    const dark = await frame(page)
    checkResolution(dark)
    await move(0.6)
    await expect.poll(async () => (await frame(page)).red, { timeout: 10_000 }).toBeGreaterThan(before.red + 15)
    bright = await frame(page)
    checkResolution(bright)
    console.log('Physical preview samples', { before, dark, bright })
  } finally {
    await page.mouse.up()
  }
  await expect(status).toHaveAttribute('aria-busy', 'false', { timeout: 10_000 })
  await expect.poll(async () => (await frame(page)).width, { timeout: 10_000 }).toBe(before.width)
  const settled = await frame(page)
  checkResolution(settled)
  expect(Math.abs(settled.red - bright.red)).toBeLessThanOrEqual(1)
})
