// node tests/desktop/preset-preview.mjs [path/to/ImageStride.exe]
// The visible canvas and SQLite catalog must both stay on the last complete edit.
import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { makeDng } from '../fixtures/dng.mjs'
import { importLooks, noiseLook, rawLook } from '../fixtures/portrait-look.mjs'
import { expect, offlineHub, session, useOrdinaryRaw, workspace } from './session.mjs'
import { findPresets, hoverUnchanged, inspectPreset } from './preset-steps.mjs'

const ctx = await workspace('preset-preview', ['face', 'segment'])
const sample = 'IMG_3023.JPG'
const state = (page, name) =>
  page.evaluate(async (name) => {
    const library = await window.imageStride.load()
    const project = library.projects.find((p) => p.id === library.active)
    const photo = project.photos.find((p) => p.name === name)
    if (project.id !== 'demo' || !photo) throw Error('仅使用独立练习项目')
    return { edit: photo.edit, exported: photo.exported }
  }, name)

await session(ctx, async ({ app, page, panel, btn, numeric, digest, screenshot }) => {
  await offlineHub(app)
  const book = page.locator('.lb-book')
  const row = (name) => btn(name, book)
  const click = (name) => row(name).click()
  const strength = book.getByRole('slider', { name: '强度', exact: true })
  const pending = page.locator('[data-look-pending]')
  const snapshot = () => state(page, sample)
  await expect(page.locator('.isv-meta')).toContainText(sample)
  await expect(page.getByText('已保存到本机', { exact: true })).toBeAttached()
  const original = await snapshot()
  const raw = await digest()
  async function unchanged() {
    await expect(pending).toHaveCount(0)
    await expect.poll(digest).toBe(raw)
    await expect.poll(snapshot).toEqual(original)
  }
  await panel('预设')
  await expect(book.locator('canvas, img, .lb-use')).toHaveCount(0)
  await expect(row('预览当前预设')).toHaveCount(0)
  await expect(row('无效果')).toBeDisabled()
  await importLooks(book, noiseLook)
  await row(noiseLook.name).hover()
  await expect(page.getByRole('tooltip').getByText('无预览图')).toBeVisible()
  await hoverUnchanged(row(noiseLook.name), digest)
  await inspectPreset(page, noiseLook.name, true)
  await expect(book.locator('.lb-dependency')).toContainText('降噪、混合祛瑕可用经典算法')
  await expect(book.locator('.lb-dependency')).toHaveAttribute('title', /已定位的人脸/)
  await unchanged()

  // Focus and pointer movement never dispatch edits. A single click does.
  await row('晨雾白纱').focus()
  await page.keyboard.press('ArrowDown')
  await expect(row('落日余温')).toBeFocused()
  await expect(page.locator('.lb-preview-hint img')).toHaveCount(2)
  await hoverUnchanged(row('晨雾白纱'), digest)
  await unchanged()
  await click('晨雾白纱')
  await expect(row('晨雾白纱')).toHaveAttribute('aria-pressed', 'true')
  await expect.poll(snapshot).toMatchObject({ edit: { values: { exposure: 0.32 } } })
  await expect.poll(digest).not.toBe(raw)
  const first = await digest()
  await page.keyboard.down('Space')
  await expect.poll(digest).toBe(raw)
  await page.keyboard.up('Space')
  await expect.poll(digest).toBe(first)
  await hoverUnchanged(row('落日余温'), digest)
  await expect(row('落日余温')).toHaveAttribute('aria-pressed', 'false')
  await page.keyboard.press('Control+z')
  await unchanged()

  // The strength field, keyboard and real pointer drag only change the
  // proposed strength. Commit once, then verify precisely what was saved.
  const search = await findPresets(book)
  await search.fill('轻修留纹')
  await inspectPreset(page, '轻修留纹', true)
  await numeric('强度', 62)
  await expect(row('应用强度')).toBeEnabled()
  await strength.press('Home')
  await expect(strength).toHaveValue('1')
  await strength.press('End')
  await expect(strength).toHaveValue('100')
  await expect(row('应用强度')).toHaveCount(0)
  await numeric('强度', 62)
  await unchanged()
  await click('应用强度')
  await expect.poll(snapshot).toMatchObject({ edit: { portrait: { values: { frequency: 16 } } } })
  await expect.poll(digest).not.toBe(raw)
  const medium = await digest()
  await strength.press('End')
  await expect(strength).toHaveValue('100')
  assert.equal(await digest(), medium)
  await click('应用强度')
  await expect.poll(snapshot).toMatchObject({ edit: { portrait: { values: { frequency: 26 } } } })
  await expect.poll(async () => ![raw, medium].includes(await digest())).toBe(true)
  await page.keyboard.press('Control+z')
  await expect.poll(digest).toBe(medium)
  await page.keyboard.press('Control+z')
  await unchanged()
  await click('筛选与排序')
  await page.keyboard.press('Escape')
  await expect(book).toBeVisible()
  await search.press('Escape')
  await expect(search).toHaveValue('')
  await search.press('Escape')
  await expect(search).toBeHidden()
  await expect(book).toBeVisible()

  await findPresets(book)
  await click('衣物')
  await inspectPreset(page, '合照自然精修', true)
  await strength.scrollIntoViewIfNeeded()
  const bounds = await strength.boundingBox()
  const seek = (x, steps = 1) =>
    page.mouse.move(bounds.x + bounds.width * x, bounds.y + bounds.height / 2, { steps })
  await seek(0.2)
  await page.mouse.down()
  await seek(0.72, 14)
  assert.equal(await digest(), raw)
  await page.mouse.up()
  const percent = Number(await strength.inputValue())
  assert.ok(percent > 50 && percent < 100)
  await unchanged()
  await screenshot('garment-strength')
  await click('应用强度')
  await expect
    .poll(snapshot)
    .toMatchObject({ edit: { garment: { wrinkles: Math.round((19 * percent) / 100) } } })
  await expect.poll(digest).not.toBe(raw)
  await page.keyboard.press('Control+z')
  await unchanged()

  await inspectPreset(page, '合照自然精修', true)
  await click('组合预设')
  await click('选择组合人像')
  await numeric('人像强度', 47)
  await btn('全部', book.getByRole('group', { name: '快速筛选预设' })).click()
  await click('晨雾白纱')
  await expect(row('选择组合色彩')).toContainText('晨雾白纱')
  await expect(row('选择组合人像')).toContainText('合照自然精修')
  await unchanged()
  await page.setViewportSize({ width: 1024, height: 668 })
  assert.ok(
    await book.evaluate((element) =>
      [element, ...element.querySelectorAll('.lb-rows,.lb-cell,.lb-tools,.lb-apply')].every(
        (node) => node.scrollWidth <= node.clientWidth + 1,
      ),
    ),
  )
  await screenshot('compact-combination')
  await click('应用组合')
  await expect
    .poll(snapshot)
    .toMatchObject({ edit: { values: { exposure: 0.32 }, garment: { wrinkles: 9 } } })
  await expect.poll(digest).not.toBe(raw)
  await click('退出组合')
  await page.keyboard.press('Control+z')
  await unchanged()
  await click('关闭预设')
  await expect(book).toHaveCount(0)

  // The reset row removes the current look, not the person's prior manual edit.
  await panel('调色')
  await numeric('曝光', -0.19)
  await expect.poll(snapshot).toMatchObject({ edit: { values: { exposure: -0.19 } } })
  await expect.poll(digest).not.toBe(raw)
  const manual = await snapshot()
  const prior = await digest()
  await panel('预设')
  await click('晨雾白纱')
  await expect(row('无效果')).toBeEnabled()
  await expect.poll(digest).not.toBe(prior)
  await click('无效果')
  await expect.poll(snapshot).toEqual(manual)
  await expect.poll(digest).toBe(prior)
  await expect(row('无效果')).toBeDisabled()
  await page.keyboard.press('Escape')
  await expect(book).toHaveCount(0)
})

// Pause exactly one new RAW bitmap at the browser decode boundary. The real
// source read, decoder, preset dispatch, renderer and persistence still run.
async function pauseDecode(page) {
  return page.evaluateHandle(() => {
    const create = window.createImageBitmap
    const gate = { waiting: false }
    const resume = new Promise((resolve) => {
      gate.resume = resolve
    })
    window.createImageBitmap = async (...args) => {
      const bitmap = await create.call(window, ...args)
      if (!(args[0] instanceof Blob) || bitmap.width !== 80 || bitmap.height !== 120) return bitmap
      window.createImageBitmap = create
      gate.waiting = true
      if (await resume) {
        bitmap.close()
        throw Error('测试用 RAW 解码失败')
      }
      return bitmap
    }
    return gate
  })
}

await session(ctx, async ({ app, page, btn, panel, choose, digest, screenshot, canvas }) => {
  await offlineHub(app)
  // pauseDecode intercepts the ordinary bitmap path. A high-precision
  // workspace goes straight to RGB16 and never creates that bitmap.
  await useOrdinaryRaw(page)
  const names = ['解码失败.dng', '关闭列表.dng', '切换照片.dng', '快速换款.dng', '主动取消.dng', '窄窗切栏.dng']
  const paths = names.map((name) => join(ctx.work, name))
  for (const path of paths) await writeFile(path, makeDng(6))
  await choose(paths)
  await page.keyboard.press('Control+o')
  const title = page.locator('.isv-meta')
  await expect(title).toContainText(names[0])
  // The first thumbnail can be ready while other imports still decode
  // same-size bitmaps. Never inject a recipe failure into an import.
  await expect(btn('停止后续导入')).toBeHidden()
  for (const name of names) await expect(btn(name, page.locator('.fs-root'))).toBeVisible()
  await expect(page.locator('.stage-progress')).toBeHidden()
  await panel('预设')
  const book = page.locator('.lb-book')
  const pending = page.locator('[data-look-pending]')
  const slow = rawLook.name
  const fast = '测试柔光'
  await importLooks(book, rawLook, { name: fast, values: { exposure: -0.33 } })
  const waiting = btn(slow, book)
  const winner = btn(fast, book)
  await expect(waiting).toBeVisible()
  await expect(winner).toBeVisible()
  const frame = () =>
    page.evaluate(
      () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
    )
  const start = async (name) => {
    await btn(name, page.locator('.fs-root')).click()
    await expect(title).toContainText(name)
    await expect(page.locator('.stage-progress')).toBeHidden()
    await expect.poll(() => canvas.evaluate((c) => [c.width, c.height])).toEqual([80, 120])
    if (!(await book.isVisible())) await panel('预设')
    await btn('全部', book.locator('.look-tab')).click()
    await expect(waiting).toBeVisible()
    await expect(page.getByText('已保存到本机', { exact: true })).toBeAttached()
    const initial = await state(page, name)
    const original = await digest()
    const gate = await pauseDecode(page)
    await waiting.click()
    await expect.poll(() => gate.evaluate((g) => g.waiting)).toBe(true)
    await expect(pending).toBeVisible()
    await expect(pending).toHaveAttribute('role', 'status')
    await expect(pending).toContainText(slow)
    await expect(waiting).toHaveAttribute('aria-pressed', 'false')
    await expect(page.locator('.blocker')).toBeHidden()
    await frame()
    assert.equal(await digest(), original, '解码未完成，画布不能先套用基础调色')
    assert.deepEqual(await state(page, name), initial, '解码未完成，数据库不能先写入部分效果')
    const release = async (fail = false) => {
      await gate.evaluate((g, reject) => g.resume(reject), fail)
      await frame()
      await gate.dispose()
    }
    return { initial, original, release }
  }

  const failed = await start(names[0])
  await screenshot('pending-look')
  await failed.release(true)
  await expect(page.locator('.notice')).toContainText('预设应用失败')
  await expect(pending).toHaveCount(0)
  assert.equal(await digest(), failed.original)
  assert.deepEqual(await state(page, names[0]), failed.initial)
  await expect(waiting).toHaveAttribute('aria-pressed', 'false')
  // A failed decode must not poison the next request or create an undo step.
  await waiting.click()
  await expect(waiting).toHaveAttribute('aria-pressed', 'true')
  await expect.poll(() => state(page, names[0])).toMatchObject({ edit: { develop: { recover: true } } })
  await page.keyboard.press('Control+z')
  await expect.poll(() => state(page, names[0])).toEqual(failed.initial)
  await expect.poll(digest).toBe(failed.original)

  const closed = await start(names[1])
  await btn('关闭预设', book).click()
  await expect(book).toHaveCount(0)
  await expect(pending).toHaveCount(0)
  await closed.release()
  assert.deepEqual(await state(page, names[1]), closed.initial)
  assert.equal(await digest(), closed.original)

  const switched = await start(names[2])
  await btn('IMG_3025.JPG', page.locator('.fs-root')).click()
  await expect(title).toContainText('IMG_3025.JPG')
  await expect(pending).toHaveCount(0)
  const other = await state(page, 'IMG_3025.JPG')
  await switched.release()
  assert.deepEqual(await state(page, names[2]), switched.initial)
  assert.deepEqual(await state(page, 'IMG_3025.JPG'), other)

  const replaced = await start(names[3])
  await winner.click()
  await replaced.release()
  await expect(winner).toHaveAttribute('aria-pressed', 'true')
  await expect(pending).toHaveCount(0)
  await expect(waiting).toHaveAttribute('aria-pressed', 'false')
  await expect.poll(() => state(page, names[3])).toMatchObject({ edit: { values: { exposure: -0.33 } } })
  assert.equal((await state(page, names[3])).edit.develop, undefined)
  await expect.poll(digest).not.toBe(replaced.original)
  await page.keyboard.press('Control+z')
  await expect.poll(() => state(page, names[3])).toEqual(replaced.initial)
  await expect.poll(digest).toBe(replaced.original)

  const cancelled = await start(names[4])
  await btn('取消应用预设', pending).click()
  await expect(pending).toHaveCount(0)
  await cancelled.release()
  await expect(waiting).toHaveAttribute('aria-pressed', 'false')
  assert.equal(await digest(), cancelled.original)
  assert.deepEqual(await state(page, names[4]), cancelled.initial)

  // Opening a panel automatically hides the preset list at this width.
  // This must not behave like explicitly pressing close or cancelling.
  await page.setViewportSize({ width: 1024, height: 668 })
  const narrow = await start(names[5])
  await panel('曲线')
  await expect(book).toHaveCount(0)
  await expect(pending).toBeVisible()
  assert.deepEqual(await state(page, names[5]), narrow.initial)
  await narrow.release()
  await expect(pending).toHaveCount(0)
  await expect.poll(() => state(page, names[5])).toMatchObject({ edit: { develop: { recover: true } } })
  await expect.poll(digest).not.toBe(narrow.original)
  await page.keyboard.press('Control+z')
  await expect.poll(() => state(page, names[5])).toEqual(narrow.initial)
  await expect.poll(digest).toBe(narrow.original)
  // Re-read after all late completions have had a chance to run. A stale
  // commit to an off-screen photo must not be masked by the next selection.
  for (const [index, run] of [failed, closed, switched, replaced].entries())
    assert.deepEqual(await state(page, names[index]), run.initial)
  assert.deepEqual(await state(page, 'IMG_3025.JPG'), other)
  console.log('预设单击、悬停不改图、强度与组合、整步提交、失败重试、取消、关闭、切图和快速换款通过')
})
