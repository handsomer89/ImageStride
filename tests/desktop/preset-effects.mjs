// node tests/desktop/preset-effects.mjs [path/to/ImageStride.exe]
// The three built-in colour recipes run entirely on the practice image.
import assert from 'node:assert/strict'
import { expect, session, workspace } from './session.mjs'
import { differences, report } from './effect-report.mjs'

// These filenames are slots in compare-report.mjs, not processing methods.
const styles = [
  ['晨雾白纱', 'classic', '0.32', { curves: true, temp: 3, saturation: -11, grain: 0 }],
  ['落日余温', 'neural', '0.1', { curves: false, temp: 36, saturation: 0, grain: 14 }],
  ['经典黑白', 'hybrid', '0.12', { curves: false, temp: 0, saturation: -100, grain: 15 }],
]
const digestPng = (png) => png.data.reduce((s, v) => (Math.imul(31, s) + v) | 0, 3)

const ctx = await workspace('presets')
await session(ctx, async ({ page, panel, btn, openDevelop, digest, work, savePng, screenshot }) => {
  await expect(page.locator('.isv-meta')).toContainText('IMG_3023.JPG')
  await expect(page.getByText('已保存到本机', { exact: true })).toBeVisible()
  const readSample = () =>
    page.evaluate(async () => {
      const library = await window.imageStride.load()
      const project = library?.projects.find((p) => p.id === library.active)
      const photo = project?.photos.find((p) => p.id === project.current)
      if (project?.id !== 'demo' || photo?.sample !== -1 || photo.name !== 'IMG_3023.JPG') return null
      const { curves, values: { temp, saturation, grain } } = photo.edit
      return { curves: !!curves?.rgb, temp, saturation, grain }
    })
  assert.ok(await readSample(), '预设报告只允许使用内置样片 IMG_3023.JPG')

  const tools = page.locator('.tools')
  const quick = btn('预设', tools)
  const shelf = page.getByRole('region', { name: '快捷预设' })
  const book = shelf.locator('.lb-book')
  const color = page.locator('.ac-panel')
  const exposure = color.getByRole('slider', { name: '曝光', exact: true })
  await page.setViewportSize({ width: 1920, height: 1080 })
  await panel('调色')
  await openDevelop('光线')
  await expect(exposure).toHaveValue('0')
  const source = await savePng(work, 'original')
  assert.deepEqual([source.width, source.height], [1536, 1024])
  const before = digestPng(source)
  await expect.poll(digest).toBe(before)

  const variants = []
  for (const [name, slot, value, expected] of styles) {
    await quick.click()
    await expect(quick).toHaveAttribute('aria-expanded', 'true')
    await expect(book).toBeVisible()
    await expect(exposure).toBeVisible()
    await expect(exposure).toHaveValue('0')
    const [left, right] = await Promise.all([shelf.boundingBox(), color.boundingBox()])
    assert.ok(left && right && left.x + left.width <= right.x + 1, '宽屏预设和调色面板不应重叠')
    await expect.poll(digest).toBe(before)

    const tile = btn(name, book)
    await tile.click()
    await expect(tile).toHaveAttribute('aria-pressed', 'true')
    await expect(exposure).toHaveValue(value)
    await expect.poll(digest).not.toBe(before)
    if (!variants.length) await screenshot('quick-presets')

    // Committed effects survive leaving the shelf.
    await quick.click()
    await expect(shelf).toBeHidden()
    await expect(exposure).toHaveValue(value)
    const image = await savePng(work, slot)
    await expect.poll(digest, { message: name + ' 的画布与导出 PNG 必须一致' }).toBe(digestPng(image))
    // Catch a partial application or leftover layers from the preceding look.
    await expect.poll(readSample, { message: name + ' 的独立参数应完整落盘' }).toEqual(expected)
    for (const other of [source, ...variants]) {
      const { changedPixels, absoluteRGB } = differences(other, image)
      const pixels = image.width * image.height
      assert.ok(changedPixels > pixels * 0.1 && absoluteRGB > pixels, name + ' 应有明显的独立调色效果')
    }
    variants.push(image)
    await btn('重置效果', tools).click()
    await expect(exposure).toHaveValue('0')
    await expect.poll(digest).toBe(before)
  }

  // On narrow screens opening the shelf must preserve the current curve channel.
  await page.setViewportSize({ width: 1024, height: 668 })
  await panel('曲线')
  const channels = page.getByRole('group', { name: '曲线通道' })
  const red = btn('红', channels)
  await red.click()
  await expect(red).toHaveAttribute('aria-pressed', 'true')
  await quick.click()
  await expect(book).toBeVisible()
  await expect(channels).toBeHidden()
  await page.keyboard.press('Escape')
  await expect(quick).toHaveAttribute('aria-expanded', 'false')
  await expect(shelf).toBeHidden()
  await expect(red).toBeVisible()
  await expect(red).toHaveAttribute('aria-pressed', 'true')
  await expect.poll(digest).toBe(before)

  await report(
    work,
    source,
    variants,
    styles.map(([name]) => name),
    '在内置样片 IMG_3023.JPG 上比较三款调色预设。每次从原片独立套用，强度均为 100%。可放大观察肤色、白衣与草地的变化。',
    { x: 0.59, y: 0.37 },
  )
})
