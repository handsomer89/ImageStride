import assert from 'node:assert/strict'
import { copyFile, mkdir, mkdtemp, readdir, readFile, realpath, writeFile, unlink } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron, expect as baseExpect } from '@playwright/test'
import { acceptAgreement, openTestProject } from './accept-agreement.mjs'
import { definition } from '../../desktop/models/manifest.cjs'
import { modelPlan } from '../../desktop/models/recommend.cjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
const local = join(root, '.local')
const expect = baseExpect.configure({ timeout: 12000 })
await mkdir(local, { recursive: true })
assert.equal(relative(await realpath(root), await realpath(local)), '.local')
async function setup(choice) {
  const folder = await mkdtemp(join(local, 'onboarding-'))
  await writeFile(
    join(folder, 'model-selection.ini'),
    '[models]\r\nbatch=1234567890123456\r\nchoice=' + choice + '\r\n',
  )
  return folder
}

async function launch(profile, tier, test) {
  const app = await _electron.launch({
    args: [
      join(root, 'tests/desktop/onboarding-fixture.cjs'),
      '--user-data-dir=' + profile,
      '--model-plan=' + tier,
      '--disable-gpu',
    ],
  })
  try {
    const page = await app.firstWindow()
    const errors = []
    page.on('pageerror', (error) => errors.push(error.message))
    page.setDefaultTimeout(12000)
    await page.setViewportSize({ width: 1024, height: 668 })
    const probe = () => app.evaluate(() => global.modelTest)
    const consent = await acceptAgreement(page, app)
    await page.locator('.project-home').waitFor()
    if (!consent) await openTestProject(page)
    await expect.poll(async () => (await probe()).lists).toBe(1)
    assert.deepEqual((await probe()).requests, [])
    assert.deepEqual((await probe()).batches, [])
    await app.evaluate(({ dialog }) => {
      dialog.showOpenDialog = async () => ({ canceled: true, filePaths: [] })
    })
    await test({
      app,
      page,
      probe,
      consent,
      set: (mode) =>
        app.evaluate((_, value) => {
          global.modelTest.mode = value
        }, mode),
      button: (name, scope = page) => scope.getByRole('button', { name, exact: typeof name === 'string' }),
      quick: page.locator('.mc-quick'),
      settings: page.locator('.is-settings'),
    })
    assert.deepEqual(errors, [])
  } catch (error) {
    console.error(profile)
    throw error
  } finally {
    await app.close()
  }
}

const lightProfile = await setup('light')
await launch(lightProfile, 'light', async ({ page, probe, quick, button, consent }) => {
  assert.ok(consent)
  await expect(button('轻量模型')).toHaveAttribute('aria-pressed', 'true')
  await expect(quick.locator('li')).toHaveCount(6)
  await expect(quick.locator('.primary')).toHaveText('下载所选模型 · 54.6 MiB')
  await expect(button('生成模型')).toContainText('10.45–16.10 GiB')
  await expect(quick.locator('.primary')).toBeInViewport()
  await button('自定义或导入').click()
  await expect(button('模型下载')).toHaveAttribute('aria-pressed', 'true')
  await expect(button('导入文件夹')).toBeVisible()
  await expect(button('导入面部精修')).toHaveAttribute('title', '导入本地文件 · face_landmarker.task')
  await button('返回设置').click()
  await expect(button('轻量模型')).toHaveAttribute('aria-pressed', 'true')
  assert.deepEqual((await probe()).batches, [])
  await page.screenshot({ path: join(lightProfile, 'initial.png') })
  await quick.locator('.primary').click()
  await expect(quick.locator('progress')).toHaveAttribute('value', /^[1-9]/)
  await button('更改千问生成模型存储位置').click()
  await expect(page.locator('.is-model-folders [role=alert]')).toContainText('请等待推理、下载或生成任务结束')
  await button('取消下载').click()
  await expect(quick).toContainText('已保留')
  await expect(quick.locator('.primary')).toContainText('继续下载')
  assert.equal((await probe()).requests.length, 1)
  await button('暂不下载').click()
  await expect(quick).toBeHidden()
  await expect(page.locator('.project-home')).toBeVisible()
  await expect(page.locator('.topbar')).toHaveCount(0)
  await page.evaluate(() =>
    localStorage.setItem('model-strategies', JSON.stringify({ pose: 'heavy', noise: 'drunet' })),
  )
})
assert.equal(await readFile(join(lightProfile, 'model-selection-seen.txt'), 'utf8'), '1234567890123456')
await launch(lightProfile, 'light', async ({ page, quick, probe, set, button, settings, consent }) => {
  assert.equal(consent, false)
  await expect(page.locator('dialog[open]')).toHaveCount(0)
  await settings.click()
  await button('常用模型').click()
  await expect(quick).toContainText('已保留')
  await set('offline')
  await quick.locator('.primary').click()
  await expect(quick.locator('.primary')).toContainText('重试下载')
  assert.ok((await probe()).requests[0].offset > 0)
  await set('bad')
  await quick.locator('.primary').click()
  await expect(quick.locator('.primary')).toBeEnabled()
  await expect(quick.locator('[role=alert]')).toContainText('选择系统代理或导入本地文件')
  await expect(quick).toContainText('已安装 0 / 6')
  await set('ok')
  await quick.locator('.primary').click()
  await expect(quick).toContainText('已安装 6 / 6')
  await expect(quick.locator('.primary')).toHaveCount(0)
  const requests = (await probe()).requests
  assert.deepEqual(new Set(requests.map((r) => r.id)), new Set(modelPlan('light').ids))
  assert.ok(requests.every((r) => !r.proxy))
  await button('高级设置').click()
  await button('模型与算法').click()
  await button('算法选择').click()
  const methods = page.locator('.model-center')
  await expect(button('自动', methods)).toHaveAttribute('aria-pressed', 'false')
  await expect(button('DRUNet', methods)).toHaveAttribute('aria-pressed', 'true')
  await button('自动', methods).click()
  await expect(button('轻量姿态', methods)).toHaveAttribute('aria-pressed', 'true')
  await expect(button('NAFNet', methods)).toHaveAttribute('aria-pressed', 'true')
  await expect(button('自动', methods)).toHaveAttribute('aria-pressed', 'true')
})
await launch(lightProfile, 'light', async ({ app, page, quick, button, settings, probe }) => {
  assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('model-strategies'))), {
    automatic: true,
  })
  await settings.click()
  await button('常用模型').click()
  await expect(quick).toContainText('已安装 6 / 6')
  await expect(quick.locator('.primary')).toHaveCount(0)
  await button('精细模型').click()
  await expect(quick).toContainText('已安装 4 / 8')
  for (const id of ['detail', 'pose-heavy']) await expect(quick.locator('[data-model="' + id + '"]')).toBeVisible()
  await button('轻量模型').click()
  await expect(quick).toContainText('已安装 6 / 6')

  // The target has one matching, privately supplied file. It must be used
  // immediately and never moved or removed, even when switching back.
  const original = join(lightProfile, 'models')
  const target = await mkdtemp(join(local, 'weights-'))
  const face = definition('face').file
  await copyFile(join(original, face), join(target, face))
  const change = async (dir, action, count) => {
    await app.evaluate(({ dialog }, path) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
    }, dir)
    await button('更改视觉模型存储位置').click()
    await button(action).click()
    await expect(page.locator('.is-model-migration')).toHaveCount(0)
    await expect(page.getByTitle(dir, { exact: true })).toBeVisible()
    await expect(quick).toContainText('已安装 ' + count + ' / 6')
    assert.deepEqual((await probe()).requests, [])
  }
  await change(target, '不迁移', 1)
  await button('自定义或导入').click()
  await expect(page.locator('.mc-row[data-model=face] .mc-actions')).toContainText('只读')
  await expect(button('移除面部精修')).toHaveCount(0)
  await button('返回设置').click()
  await change(original, '不迁移', 6)
  await change(target, '迁移模型', 6)
  assert.deepEqual(await readdir(original), [])
  await change(original, '迁移模型', 5)
  // Switching back never moves the user's copy. Explicit import may copy it.
  assert.deepEqual(await readdir(target), [face])
  await button('自定义或导入').click()
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
  }, join(target, face))
  await button('导入面部精修').click()
  await expect(button('移除面部精修')).toBeVisible()
  assert.deepEqual(await readFile(join(target, face)), await readFile(join(original, face)))
})
// Reclaim only the synthetic files we just verified inside this new profile.
const fixtureDir = join(lightProfile, 'models')
assert.equal(relative(fixtureDir, await realpath(fixtureDir)), '')
for (const id of modelPlan('light').ids) {
  const { file, bytes } = definition(id)
  const path = join(fixtureDir, file)
  const data = await readFile(path)
  assert.equal(data.byteLength, bytes)
  assert.ok(data.every((byte) => byte === 7))
  await unlink(path)
}
// High-detail downloads must stay intact even with compact runtime limits.
const fineProfile = await setup('standard')
await launch(fineProfile, 'standard', async ({ page, button, quick, probe }) => {
  const memory = await page.evaluate(async () => ({
    compact: window.imageStride.compact,
    ramGiB: (await window.imageStride.previewMemory()).ramGiB,
  }))
  assert.deepEqual(memory, { compact: true, ramGiB: 16 })
  await expect(button('精细模型')).toHaveAttribute('aria-pressed', 'true')
  await expect(quick.locator('.primary')).toHaveText('下载所选模型 · 185.4 MiB')
  await expect(quick.locator('.primary')).toBeInViewport()
  const ids = () => quick.locator('li').evaluateAll((rows) => rows.map((r) => r.dataset.model))
  assert.deepEqual(await ids(), modelPlan('standard').ids)
  assert.equal(await page.evaluate(() => localStorage.getItem('model-bundle')), 'standard')
  await button('轻量模型').click()
  assert.deepEqual(await ids(), modelPlan('light').ids)
  await button('精细模型').click()
  assert.deepEqual((await probe()).requests, [])
  await quick.locator('.primary').click()
  await expect(quick.locator('progress')).toHaveAttribute('value', /^[1-9]/)
  assert.deepEqual((await probe()).batches, [modelPlan('standard').ids])
  await expect(button('轻量模型')).toBeDisabled()
  await button('取消下载').click()
  await expect(quick).toContainText('已保留')
  await expect(button('轻量模型')).toBeEnabled()
})
const skip = await setup('skip')
await launch(skip, 'standard', async ({ page, quick, button, settings, probe }) => {
  await openTestProject(page)
  await expect(page.locator('dialog[open]')).toHaveCount(0)
  await button('人像', page.locator('.panel-rail')).click()
  const natural = button('自然美肤')
  await expect(natural).toBeDisabled()
  await natural.hover()
  const tip = page.getByRole('tooltip').filter({ hasText: '缺少模型 · 面部精修' })
  await expect(tip).toBeInViewport()
  await page.mouse.move(4, 4)
  await expect(tip).toHaveCount(0)
  await natural.focus()
  await expect(tip).toBeVisible()
  await expect(natural).toHaveAccessibleDescription('缺少模型 · 面部精修')
  await page.keyboard.press('Enter')
  await page.keyboard.press('Space')
  await expect(page.locator('dialog[open]')).toHaveCount(0)
  await page.keyboard.press('Tab')
  await expect(tip).toHaveCount(0)
  await button(/启用人脸和五官调整/).click()
  await expect(quick).toContainText('此功能需要的模型')
  await expect(quick.locator('li')).toHaveCount(1)
  await expect(quick.locator('.primary')).toContainText('3.6 MiB')
  await button('暂不下载').click()
  await button('算法·模型选择').click()
  await expect(button('自动', page.locator('.model-center'))).toHaveAttribute('aria-pressed', 'true')
  await button('返回设置').click()
  await expect(button('高级设置')).toHaveAttribute('aria-pressed', 'true')
  await page.keyboard.press('Escape')
  await settings.click()
  await page.getByLabel('界面语言').selectOption('en-US')
  await button('AI models').click()
  for (const title of ['Lightweight models', 'High-detail models'])
    await expect(button(title)).toHaveAttribute('aria-pressed', 'false')
  await expect(quick.locator('.primary')).toHaveCount(0)
  await button('High-detail models').click()
  await expect(button('High-detail models')).toHaveAttribute('aria-pressed', 'true')
  await expect(quick.locator('li')).toHaveCount(8)
  await expect(quick.locator('.primary')).toContainText('185.4 MiB')
  await expect(page.locator('.is-preferences')).not.toContainText(/[\u3400-\u9fff]/)
  await expect(quick.locator('.primary')).toBeInViewport({ ratio: 0.98 })
  const overflow = await page
    .locator('.modal-content, .mc-quick, .mc-quick-actions, .is-preferences > nav')
    .evaluateAll((nodes) =>
      nodes
        .filter((node) => node.scrollWidth > node.clientWidth + 1)
        .map((n) => [n.className, n.clientWidth, n.scrollWidth]),
    )
  await page.screenshot({ path: join(skip, 'english.png') })
  assert.deepEqual(overflow, [])
  await page.keyboard.press('Escape')
  await button('Natural Skin').focus()
  await expect(button('Natural Skin')).toHaveAccessibleDescription('Missing model · Facial Retouching')
  await expect(page.getByRole('tooltip').filter({ hasText: 'Missing model · Facial Retouching' })).toBeInViewport()
  await settings.click()
  await button('AI models').click()
  await button('Generation Models').click()
  await expect(button('Generation Models', page.locator('.model-center'))).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  await page.keyboard.press('Escape')
  await settings.click()
  await button('Advanced settings').click()
  await button('Models & Algorithms').click()
  await button('Algorithms').click()
  await expect(page.locator('.mc-tabs')).not.toContainText(/[\u3400-\u9fff]/)
  await expect(page.locator('.ms-head')).not.toContainText(/[\u3400-\u9fff]/)
  await page.keyboard.press('Escape')
  await settings.click()
  await button('Advanced settings').click()
  await button('GPU acceleration').click()
  await expect(page.locator('.vision-device')).not.toContainText(/[\u3400-\u9fff]/)
  await expect(page.locator('.vision-device select')).toHaveValue('auto')
  assert.deepEqual((await probe()).requests, [])
})
console.log(
  '轻量、精细与跳过、单次确认、批量取消、重启续传、离线/校验失败重试、旧算法迁移、中英文和独立生成模型入口通过',
)
