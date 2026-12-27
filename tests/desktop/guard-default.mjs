// node tests/desktop/guard-default.mjs - [legacy|portrait|manual]
// Run only the specified cases when diagnosing a failure. The entire run uses
// one disposable, offline album and three local models. No photos are exported.
import assert from 'node:assert/strict'
import { prime } from './model-cache.mjs'
import { expect, session, workspace } from './session.mjs'

const cases = ['legacy', 'portrait', 'manual']
const run = new Set(process.argv.length > 3 ? process.argv.slice(3) : cases)
for (const name of run) assert.ok(cases.includes(name), name)
const ctx = await workspace('guard-default')
const hero = 'IMG_3023.JPG'
const body = 'IMG_3021.JPG'
const other = 'IMG_3025.JPG'

// Read the committed recipe through the same API as a fresh launch. An enabled
// checkbox alone cannot prove that an actual single-channel matte was saved.
function state(page, name) {
  return page.evaluate(async (name) => {
    const library = await window.imageStride.load()
    const project = library?.projects.find((p) => p.id === library.active)
    const photo = project?.photos.find((p) => p.name === name)
    if (project?.id !== 'demo' || !Number.isInteger(photo?.sample)) throw Error('仅允许内置练习照片')
    const edit = photo.edit
    const matte = edit.guard?.matte
    const saved = !!(
      matte?.w &&
      matte.h &&
      matte.planes === 1 &&
      new Map(library.editAssetsV1).get(matte.payload)
    )
    return { edit, saved }
  }, name)
}

function controls({ page, btn, canvas }) {
  const guard = page.locator('.guard-panel')
  const toggle = guard.getByRole('checkbox', { name: '启用背景保护' })
  const blocker = page.getByRole('dialog', { name: '正在本机处理' })
  const title = page.locator('.isv-meta')
  const loaded = async (name) => {
    await expect(title).toContainText(name)
    await expect(canvas).toBeVisible()
    await expect(page.getByText('已保存到本机', { exact: true })).toBeAttached()
  }
  const select = async (name) => {
    await btn(name, page.locator('.fs-root')).click()
    await loaded(name)
  }
  const expand = async (name, scope = page) => {
    const header = btn(name, scope)
    if ((await header.getAttribute('aria-expanded')) === 'false') await header.click()
    await expect(header).toHaveAttribute('aria-expanded', 'true')
  }
  const push = async () => {
    await btn('液化', page.locator('.tools')).click()
    await expect(btn('结束液化')).toBeVisible()
    const frame = await canvas.boundingBox()
    assert.ok(frame)
    // The grass and sky beside the subject give a measurable difference
    // when a protected background is compared with a plain brush stroke.
    const move = (x, steps) =>
      page.mouse.move(frame.x + frame.width * x, frame.y + frame.height * 0.42, { steps })
    await move(0.16, 1)
    await page.mouse.down()
    await move(0.22, 4)
    await page.mouse.up()
    await expect(blocker).toBeHidden()
    await btn('结束液化').click()
  }
  return { guard, toggle, blocker, select, expand, push, loaded }
}

// Pause only the first 512 px segmentation bitmap. Face/pose detection is
// complete before this point. The worker still receives real image pixels.
function delayMask(page) {
  return page.evaluateHandle(() => {
    const create = window.createImageBitmap
    const gate = { waiting: false }
    const resume = new Promise((resolve) => {
      gate.resume = resolve
    })
    window.createImageBitmap = async (...args) => {
      const bitmap = await create.call(window, ...args)
      if (!(args[0] instanceof HTMLCanvasElement) || args[1]?.resizeWidth !== 512) return bitmap
      window.createImageBitmap = create
      gate.waiting = true
      await resume
      return bitmap
    }
    return gate
  })
}

let legacy
if (run.has('legacy')) {
  await session(ctx, async (ui) => {
    const { page, btn, panel, digest } = ui
    const { guard, toggle, push, select } = controls(ui)
    await page.context().setOffline(true)
    await page.evaluate(() => {
      window.guardDownloads = []
      window.imageStride.onModelEvent(({ id, state }) => {
        if (state === 'queued' || state === 'downloading') window.guardDownloads.push(id)
      })
    })
    await select(other)
    await panel('人像')
    await expect(guard).toHaveAttribute('data-state', 'missing')
    await expect(toggle).toBeChecked()
    await expect(guard).toContainText('需安装模型')
    const clean = await digest()
    await push()
    await expect.poll(digest).not.toBe(clean)
    await expect.poll(async () => (await state(page, other)).edit.warps.length).toBeGreaterThan(0)
    legacy = await state(page, other)
    assert.equal(legacy.edit.guard, undefined)
    await btn('安装模型', guard).click()
    const models = page.getByRole('dialog', { name: '模型中心' })
    await expect(models).toBeVisible()
    await btn('关闭', models).click()
    assert.deepEqual(await page.evaluate(() => window.guardDownloads), [])
    console.log('无分割模型时可手动液化，入口可进入模型中心，未自动下载')
  })
}

await prime(ctx.profile, run.has('portrait') ? ['face', 'pose-lite', 'segment'] : ['segment'])
let paused, off
await session(ctx, async (ui) => {
  const { page, btn, panel, numeric, digest, screenshot } = ui
  const { guard, toggle, blocker, loaded, select, expand, push } = controls(ui)
  const rail = btn('人像', page.locator('.panel-rail'))
  await page.context().setOffline(true)
  await loaded(legacy ? other : hero)
  await panel('人像')
  if (legacy) {
    await expect(btn('立即保护', guard)).toBeVisible()
    await expect(blocker).toBeHidden()
    assert.deepEqual(await state(page, other), legacy)
    await select(hero)
    assert.deepEqual(await state(page, other), legacy)
    console.log('补装本地分割模型后浏览旧手调照片，原有液化保持不变')
  }
  if (!run.has('portrait') && !run.has('manual')) return
  const initial = await state(page, hero)
  assert.equal(initial.edit.guard, undefined)
  await expect(guard).toHaveAttribute('data-state', 'auto')
  await expect(toggle).toBeChecked()
  await expect(rail).toHaveAttribute('data-adjusted', 'false')
  await expect(btn('撤销')).toBeDisabled()
  if (run.has('portrait')) {
    await expect(page.locator('.pt-status')).toHaveAccessibleDescription(/^1 张脸/)
    await expect(guard).toBeInViewport({ ratio: 0.95 })
    await expect(btn('液化背景修复', guard)).toHaveAttribute('aria-expanded', 'false')
    await screenshot('guard-start')
    await expand('面部重塑')
    const gate = await delayMask(page)
    try {
      const input = page.getByLabel('瘦脸数值', { exact: true })
      await input.fill('36')
      await input.press('Enter')
      await expect.poll(() => gate.evaluate((g) => g.waiting), { timeout: 10000 }).toBe(true)
      await expect(blocker).toBeVisible()
      assert.deepEqual(await state(page, hero), initial)
      await btn('取消', blocker).click()
    } finally {
      await gate.evaluate((g) => g.resume())
      await gate.dispose()
    }
    await expect(blocker).toBeHidden()
    await expect(btn('撤销')).toBeDisabled()
    await select(body)
    await expect(page.locator('.pt-status')).toHaveAccessibleDescription(/ · 1 个姿态$/)
    assert.deepEqual(await state(page, hero), initial)
    const untouched = await state(page, body)
    await expect(guard).toHaveAttribute('data-state', 'auto')
    await expand('全身美型')
    await numeric('一键瘦身', 52)
    await expect(guard).toHaveAttribute('data-state', 'ready')
    await expect
      .poll(() => state(page, body))
      .toMatchObject({
        saved: true,
        edit: { guard: { enabled: true }, portrait: { values: { slimBody: 52 } } },
      })
    await page.keyboard.press('Control+z')
    await expect.poll(() => state(page, body)).toEqual(untouched)
    await select(hero)
    await expect(page.locator('.pt-status')).toHaveAccessibleDescription(/^1 张脸/)
    assert.deepEqual(await state(page, hero), initial)
    const clean = await digest()
    await expand('面部重塑')
    await numeric('瘦脸', 64)
    await expect(guard).toHaveAttribute('data-state', 'ready')
    await expect(rail).toHaveAttribute('data-adjusted', 'true')
    await expect
      .poll(() => state(page, hero))
      .toMatchObject({
        saved: true,
        edit: { guard: { enabled: true, manual: true }, portrait: { values: { slimFace: 64 } } },
      })
    await expect.poll(digest).not.toBe(clean)
    await page.keyboard.press('Control+z')
    await expect.poll(() => state(page, hero)).toEqual(initial)
    await expect.poll(digest).toBe(clean)
    await expect(rail).toHaveAttribute('data-adjusted', 'false')
    console.log('取消不留历史，换片互不影响，瘦脸与瘦身各自首次调整同步保护并一次撤销')
  }
  if (!run.has('manual')) return
  await push()
  await expect(guard).toHaveAttribute('data-state', 'ready')
  await expect
    .poll(() => state(page, hero))
    .toMatchObject({
      saved: true,
      edit: { guard: { enabled: true, manual: true } },
    })
  const protectedEdit = await state(page, hero)
  assert.ok(protectedEdit.edit.warps.length > 0)
  await page.keyboard.press('Control+z')
  await expect.poll(() => state(page, hero)).toEqual(initial)
  await page.keyboard.press('Control+y')
  await expect.poll(() => state(page, hero)).toEqual(protectedEdit)
  const fixed = await digest()
  const compare = btn('对比背景保护', guard)
  await expect(btn('液化背景修复', guard)).toHaveAttribute('aria-expanded', 'false')
  await compare.click()
  await expect(page.locator('.isv-tag').first()).toHaveText('未保护')
  await expect(page.locator('.isv-tag').last()).toHaveText('背景保护')
  await screenshot('manual-guard')
  await compare.click()
  await expand('液化背景修复', guard)
  await expect(guard.getByLabel('应用于手动液化')).toBeChecked()
  await numeric('保护力度', 0)
  await expect(guard).toHaveAttribute('data-state', 'zero')
  await expect(compare).toHaveCount(0)
  await btn('恢复力度', guard).click()
  await expect.poll(digest).toBe(fixed)
  await toggle.uncheck()
  await expect(guard).toHaveAttribute('data-state', 'paused')
  await expect.poll(digest).not.toBe(fixed)
  await expect
    .poll(() => state(page, hero))
    .toMatchObject({ saved: true, edit: { guard: { enabled: false } } })
  paused = await state(page, hero)
  assert.equal(paused.edit.guard.matte.payload, protectedEdit.edit.guard.matte.payload)
  await select(other)
  await expect(toggle).toBeChecked()
  await toggle.uncheck()
  await expect(guard).toHaveAttribute('data-state', 'paused')
  const previous = await state(page, other)
  await push()
  await expect
    .poll(async () => (await state(page, other)).edit.warps.length)
    .toBeGreaterThan(previous.edit.warps.length)
  off = await state(page, other)
  assert.equal(off.edit.guardPaused, true)
  assert.equal(off.edit.guard, undefined)
})
if (run.has('manual')) {
  await session(ctx, async (ui) => {
    const { panel } = ui
    const { guard, toggle, select, loaded } = controls(ui)
    await loaded(other)
    await panel('人像')
    await expect(guard).toHaveAttribute('data-state', 'paused')
    await expect(toggle).not.toBeChecked()
    assert.deepEqual(await state(ui.page, other), off)
    await select(hero)
    await expect(guard).toHaveAttribute('data-state', 'paused')
    await expect(toggle).not.toBeChecked()
    assert.deepEqual(await state(ui.page, hero), paused)
    await toggle.check()
    await expect(guard).toHaveAttribute('data-state', 'ready')
    await expect.poll(async () => (await state(ui.page, hero)).edit.guard?.enabled).toBe(true)
    assert.equal((await state(ui.page, hero)).edit.guard.matte.payload, paused.edit.guard.matte.payload)
    console.log('手动液化默认保护、对比与暂停通过，已生成或待生成的关闭选择均随项目保留')
  })
}
