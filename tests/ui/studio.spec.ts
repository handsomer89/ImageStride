import { readFile } from 'node:fs/promises'
import { test as base, expect, type Page } from '@playwright/test'
import { unzipSync } from 'fflate'

// Each test gets Playwright's fresh browser context. Exercise the distributed file,
// not the Vite server, without touching the user's photos or browser profile.
const test = base.extend({
  page: async ({ page }, use) => {
    const external: string[] = []
    const errors: string[] = []
    page.context().on('request', (request) => {
      if (/^https?:/i.test(request.url())) external.push(request.url())
    })
    page.on('pageerror', (error) => errors.push(error.message))
    await page.goto(new URL('../../dist/index.html', import.meta.url).href)
    await expect(page.getByTitle('本地项目', { exact: true })).toBeVisible()
    await use(page)
    expect(external, '离线原型不应发起外部请求').toEqual([])
    expect(errors, '未捕获的应用异常').toEqual([])
  },
})

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })

async function adjust(page: Page, label: string, value: number) {
  const input = page.getByRole('textbox', { name: label + '数值', exact: true })
  await input.fill(String(value))
  await input.press('Enter')
  await expect(page.getByRole('slider', { name: label, exact: true })).toHaveValue(String(value))
}

async function checkPhoto(page: Page, name: string, exposure: number, temperature: number) {
  await button(page, name).click()
  await expect(page.getByText(name, { exact: true })).toBeVisible()
  for (const group of ['光影', '白平衡']) {
    const toggle = button(page, group)
    if ((await toggle.getAttribute('aria-expanded')) === 'false') await toggle.click()
  }
  await expect(page.getByRole('slider', { name: '曝光', exact: true })).toHaveValue(String(exposure))
  await expect(page.getByRole('slider', { name: '色温', exact: true })).toHaveValue(String(temperature))
}

async function selectTargets(page: Page) {
  await button(page, 'A.png').click()
  for (const name of ['B.png', 'C.png']) {
    await button(page, name).click({ modifiers: ['Control'] })
  }
  await expect(button(page, '导出 (3)')).toBeEnabled()
  await expect(page.getByText('A.png', { exact: true })).toBeVisible()
}

async function download(page: Page, count: number) {
  const pending = page.waitForEvent('download')
  await button(page, '导出 ' + count + ' 张').click()
  const file = await pending
  expect(await file.failure()).toBeNull()
  const bytes = await readFile(await file.path())
  await button(page, '完成').click()
  return { bytes, name: file.suggestedFilename() }
}

// Decode the actual downloaded bytes with a browser codec, without reading app state.
async function inspect(page: Page, bytes: Uint8Array) {
  return page.evaluate(async (b64) => {
    const data = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
    const image = await createImageBitmap(new Blob([data]))
    const { width, height } = image
    const ctx = new OffscreenCanvas(32, 32).getContext('2d')!
    ctx.drawImage(image, 0, 0, 32, 32)
    image.close()
    const pixels = ctx.getImageData(0, 0, 32, 32).data
    let sum = 0
    for (let i = 0; i < pixels.length; i += 4) sum += pixels[i] + pixels[i + 1] + pixels[i + 2]
    return { width, height, brightness: sum / (32 * 32 * 3) }
  }, Buffer.from(bytes).toString('base64'))
}

test('离线项目 · 选择性同步、手动保护、逐张撤销、重开与实际导出', async ({ page }) => {
  // Use identical inputs so we can compare the resulting edits in the ZIP.
  const source = await readFile(new URL('../../src/assets/summer.png', import.meta.url))
  await page.getByTitle('本地项目', { exact: true }).click()
  await page.getByPlaceholder('新项目名称').fill('离线验收')
  await button(page, '新建项目').click()
  const choose = page.waitForEvent('filechooser')
  await button(page, '导入照片').click()
  await (
    await choose
  ).setFiles(
    ['A.png', 'B.png', 'C.png'].map((name) => ({
      name,
      mimeType: 'image/png',
      buffer: source,
    })),
  )
  await checkPhoto(page, 'A.png', 0, 0)
  await adjust(page, '曝光', 0.35)
  await adjust(page, '色温', 18)
  await selectTargets(page)
  await button(page, '批量同步设置').click()
  const dialog = page.getByRole('dialog', { name: '批量同步设置' })
  await expect(dialog.getByRole('checkbox', { name: '色温', exact: true })).toBeChecked()
  await dialog.getByRole('checkbox', { name: '曝光', exact: true }).uncheck()
  await button(page, '同步至 2 张').click()
  await checkPhoto(page, 'C.png', 0, 18)
  await checkPhoto(page, 'B.png', 0, 18)

  await adjust(page, '曝光', -0.25)
  await checkPhoto(page, 'A.png', 0.35, 18)
  await adjust(page, '色温', 31)
  await selectTargets(page)
  await page.keyboard.press('Control+c')
  await expect(dialog.getByRole('checkbox', { name: '保留单张手动调整' })).toBeChecked()
  await expect(dialog.getByText(/将跳过\s*1\s*张/)).toBeVisible()
  await button(page, '同步至 2 张').click()
  await checkPhoto(page, 'B.png', -0.25, 31)
  await checkPhoto(page, 'C.png', 0.35, 31)
  await page.keyboard.press('Control+z')
  await checkPhoto(page, 'C.png', 0, 18)
  await checkPhoto(page, 'B.png', -0.25, 31)
  await page.keyboard.press('Control+z')
  await checkPhoto(page, 'B.png', -0.25, 18)
  await checkPhoto(page, 'C.png', 0, 18)
  await button(page, '重做').click()
  await checkPhoto(page, 'B.png', -0.25, 18)
  await button(page, '重做').click()
  await checkPhoto(page, 'B.png', -0.25, 31)
  await checkPhoto(page, 'C.png', 0.35, 31)

  await expect(page.getByText('已保存到本机', { exact: true })).toBeVisible()
  await page.reload()
  await expect(button(page, '离线验收')).toBeVisible()
  await expect(page.getByText('C.png', { exact: true })).toBeVisible()
  await expect(button(page, '撤销')).toBeDisabled()
  await expect(button(page, '重做')).toBeDisabled()
  await checkPhoto(page, 'C.png', 0.35, 31)
  await checkPhoto(page, 'B.png', -0.25, 31)
  await checkPhoto(page, 'A.png', 0.35, 31)
  await selectTargets(page)
  await button(page, '批量同步设置').click()
  await expect(dialog.getByText(/将跳过\s*1\s*张/)).toBeVisible()
  await dialog.getByRole('button', { name: '取消', exact: true }).click()
  await button(page, 'A.png').click()
  await button(page, '导出').click()
  const jpeg = await download(page, 1)
  expect(jpeg.name).toBe('A_精修.jpg')
  expect(jpeg.bytes.subarray(0, 3).toString('hex')).toBe('ffd8ff')
  const full = await inspect(page, jpeg.bytes)
  expect(full.width).toBe(source.readUInt32BE(16))
  expect(full.height).toBe(source.readUInt32BE(20))

  await selectTargets(page)
  await button(page, '导出 (3)').click()
  const output = page.getByRole('dialog', { name: '导出照片' })
  await output.locator('.ex-list button[title^="C.png →"]').click()
  await output.getByRole('button', { name: '预览本张', exact: true }).click()
  await expect(output.locator('.ex-proof')).toContainText('预览')
  const first = await output.evaluateHandle(node => {
    const log: string[] = []
    const observer = new MutationObserver(() => {
      const progress = node.querySelector('.ex-progress > div')?.textContent
      if (progress?.includes('.jpg')) {
        log.push(progress)
        observer.disconnect()
      }
    })
    observer.observe(node, { subtree: true, childList: true, characterData: true })
    return log
  })
  const zip = await download(page, 3)
  expect(await first.jsonValue()).toEqual([expect.stringMatching(/1 \/ 3.*C_精修\.jpg/)])
  await first.dispose()
  expect(zip.name).toMatch(/\.zip$/)
  const files = unzipSync(zip.bytes)
  expect(Object.keys(files)).toEqual(['A_精修.jpg', 'B_精修.jpg', 'C_精修.jpg'])
  expect(jpeg.bytes.equals(files['A_精修.jpg'])).toBe(true)
  expect(jpeg.bytes.equals(files['C_精修.jpg'])).toBe(true)
  const protectedPhoto = await inspect(page, files['B_精修.jpg'])
  expect(protectedPhoto.brightness).toBeLessThan(full.brightness - 1)
})

test('独立项目 · 正方形裁剪后按指定长边导出 PNG', async ({ page }) => {
  await expect(button(page, '光影')).toHaveAttribute('aria-expanded', 'false')
  await button(page, '裁剪').click()
  await page.getByLabel('裁剪比例').selectOption('1:1')
  await button(page, '应用').click()
  await button(page, '导出').click()
  await button(page, 'PNG').click()
  await page.getByLabel('输出尺寸').selectOption('edge')
  await page.getByLabel('长边像素').fill('256')
  const png = await download(page, 1)
  expect(png.name).toMatch(/\.png$/)
  expect(png.bytes.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a')
  expect(await inspect(page, png.bytes)).toMatchObject({ width: 256, height: 256 })
})
