// Use only the bundled sample in a new offline catalog. No third-party output needed.
import assert from 'node:assert/strict'
import { expect, session, workspace } from './session.mjs'

const ctx = await workspace('exposure')
const hash = (image) => image.data.reduce((s, v) => (Math.imul(31, s) + v) | 0, 3)
function measure({ data, width, height }) {
  let white = 0,
    clipped = 0,
    light = 0
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i],
      g = data[i + 1],
      b = data[i + 2]
    white += Math.min(r, g, b) === 255
    clipped += Math.max(r, g, b) === 255
    light += r * 0.299 + g * 0.587 + b * 0.114
  }
  const n = width * height
  return { white: white / n, clipped: clipped / n, light: light / n }
}

let saved
await session(ctx, async ({ page, panel, openDevelop, numeric, btn, digest, savePng, work }) => {
  await panel('调色')
  await openDevelop('光线')
  await expect(page.locator('.isv-meta')).toContainText('IMG_3023.JPG')
  const toggle = btn('柔和曝光')
  const check = (enabled) => expect(toggle).toHaveAttribute('aria-pressed', String(enabled))
  const output = async (file) => {
    const image = await savePng(work, file)
    assert.deepEqual([image.width, image.height], [1536, 1024])
    await expect.poll(digest, { message: file + ' 的预览和 PNG 不一致' }).toBe(hash(image))
    return measure(image)
  }
  await check(true)
  const original = await digest()
  await toggle.click()
  await check(false)
  await expect.poll(digest).toBe(original)
  await numeric('曝光', 0.5)
  const linear = await output('linear-plus')
  const linearHash = await digest()
  await toggle.click()
  await check(true)
  const soft = await output('soft-plus')
  const softHash = await digest()
  assert.ok(linear.white > 0.05 && soft.white < 0.001 && soft.clipped < 0.005)
  assert.ok(soft.light > 170 && soft.light < linear.light)
  await page.keyboard.press('Control+z')
  await check(false)
  await expect.poll(digest).toBe(linearHash)
  await page.keyboard.press('Control+y')
  await check(true)
  await expect.poll(digest).toBe(softHash)
  await btn('保存预设').click()
  const form = page.locator('.sy-dialog')
  await expect(form.getByRole('checkbox', { name: '曝光', exact: true })).toBeChecked()
  await form.getByLabel('预设名称', { exact: true }).fill('亮部层次')
  await form.locator('.sy-confirm').click()
  await expect(form).toBeHidden()
  await numeric('曝光', -0.5)
  const under = await output('soft-minus')
  assert.ok(under.light < 145 && under.light > 125)
  await toggle.click()
  await check(false)
  const legacy = await output('linear-minus')
  saved = await digest()
  await expect(page.getByText('已保存到本机', { exact: true })).toBeVisible()
  console.log('原尺寸输出的通道溢出率、纯白率和平均亮度', { linear, soft, legacy, under })
})

await session(ctx, async ({ page, panel, openDevelop, btn, digest }) => {
  await panel('调色')
  await openDevelop('光线')
  await expect(btn('柔和曝光')).toHaveAttribute('aria-pressed', 'false')
  await expect.poll(digest).toBe(saved)
  const stored = await page.evaluate(async () => {
    const lib = await window.imageStride.load()
    return lib.presets.find((p) => p.name === '亮部层次')
  })
  assert.equal(stored?.values.exposure, 0.5)
  assert.equal(stored?.softExposure, true)
  console.log('曝光切换、撤销重做、预设、原尺寸预览与导出、重开持久化通过')
})
