// Exercise the real settings, IPC and directory switch. The test only
// supplies native dialog responses. All files live in fresh test profiles.
import assert from 'node:assert/strict'
import { mkdir, open, readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { manifest } from '../../desktop/generation/catalog.cjs'
import { definition } from '../../desktop/models/manifest.cjs'
import { expect, openSettings, session, workspace } from './session.mjs'

const ctx = await workspace('storage')
const names = { models: '视觉模型', diffusion: '千问生成模型' }
const defaults = { models: join(ctx.profile, 'models'), diffusion: join(ctx.profile, 'diffusion') }
const targets = { models: join(ctx.work, '视觉模型'), diffusion: join(ctx.work, '千问模型') }
await mkdir(join(ctx.profile, 'diagnostics'), { recursive: true })
await writeFile(join(ctx.profile, 'diagnostics', 'events-1.jsonl'), '{"event":"app.ready"}\n')
const sentinel = 'untouched'
const sample = 'original.jpg'
for (const path of [...Object.values(defaults), ...Object.values(targets)]) {
  await mkdir(path, { recursive: true })
  await writeFile(join(path, sample), sentinel, { flag: 'wx' })
}

await session(ctx, async ({ app, page, btn, choose, screenshot, digest }) => {
  const before = await digest()
  await app.evaluate(({ session }) => {
    globalThis.transfers = 0
    session.defaultSession.webRequest.onBeforeRequest(
      { urls: ['https://*/*', 'http://*/*'] },
      (_request, next) => {
        globalThis.transfers++
        next({ cancel: true })
      },
    )
  })
  const settings = await openSettings(page)
  await btn('常用模型', settings).click()
  const locations = async () => page.evaluate(() => window.imageStride.modelLocations())
  const folders = page.getByRole('region', { name: '存储管理' })
  const confirm = page.getByRole('dialog', { name: '是否将已下载的模型迁移至新位置？' })
  const change = (kind) => btn('更改' + names[kind] + '存储位置', folders)
  const check = async (paths) => {
    await expect(confirm).toBeHidden()
    for (const path of Object.values(paths)) await expect(folders.getByTitle(path, { exact: true })).toBeVisible()
    assert.deepEqual(await locations(), paths)
  }
  await check(defaults)
  await btn('轻量模型', settings).click()
  await expect(change('diffusion')).toBeInViewport({ ratio: 1 })
  await expect(folders.getByText('旧缓存')).toBeVisible()
  await screenshot('storage-management')
  await btn('清理', folders).click()
  await expect(folders.getByText('旧缓存')).toHaveCount(0)
  await assert.rejects(stat(join(ctx.profile, 'diagnostics', 'events-1.jsonl')), { code: 'ENOENT' })
  await screenshot('settings-model-folders')
  for (const kind of ['models', 'diffusion']) {
    await choose([targets[kind]])
    await change(kind).click()
    await expect(confirm).toContainText(targets[kind])
    await expect(confirm).toContainText(names[kind])
    await expect(confirm).toContainText('不迁移时，缺失的模型需要重新下载。')
    await expect(confirm.getByRole('button')).toHaveText(['取消', '不迁移', '迁移模型'])
    await screenshot('migration-' + kind)
    if (kind === 'models') await btn('取消', confirm).click()
    else await page.keyboard.press('Escape')
    await check(defaults)
  }
  await page.setViewportSize({ width: 1024, height: 668 })
  await choose([defaults.diffusion])
  await change('models').click()
  await expect(folders.getByRole('alert')).toContainText('独立的本地文件夹')
  await check(defaults)
  const conflict = join(ctx.work, 'conflict')
  const existing = join(conflict, manifest[0].file)
  await mkdir(conflict)
  await writeFile(existing, sentinel, { flag: 'wx' })
  await choose([conflict])
  await change('diffusion').click()
  await btn('迁移模型', confirm).click()
  await expect(folders.getByRole('alert')).toContainText('同名文件')
  await check(defaults)
  assert.equal(await readFile(existing, 'utf8'), sentinel)
  await choose([targets.models])
  await change('models').click()
  await btn('不迁移', confirm).click()
  await check({ ...defaults, models: targets.models })
  await choose([targets.diffusion])
  await change('diffusion').click()
  await btn('迁移模型', confirm).click()
  await check(targets)
  await expect(btn('轻量模型', settings)).toHaveAttribute('aria-pressed', 'true')
  await expect(folders.getByRole('alert')).toHaveCount(0)
  await page.setViewportSize({ width: 1440, height: 900 })
  await btn('生成模型', settings).click()
  const generation = page.locator('.qgm')
  await expect(generation.locator('.qgm-file')).toHaveCount(3)
  await expect(btn('复用已有模型库', generation)).toHaveCount(0)
  await expect(btn('取消关联', generation)).toHaveCount(0)
  for (const action of ['library', 'disconnect'])
    await assert.rejects(page.evaluate((key) => window.imageStride.generation.models(key), action), /未知的生成设置操作/)
  await screenshot('qwen-models')
  await generation.getByRole('button', { name: /Turbo · INT4/ }).click()
  await expect(btn('关联 INT4 文件夹', generation)).toBeVisible()
  await screenshot('qwen-int4')
  await page.keyboard.press('Escape')
  assert.equal(await digest(), before)
  assert.equal(await app.evaluate(() => globalThis.transfers), 0)
})

await session(ctx, async ({ page, btn, choose }) => {
  const settings = await openSettings(page)
  await btn('常用模型', settings).click()
  await expect(btn('轻量模型', settings)).toHaveAttribute('aria-pressed', 'true')
  for (const path of Object.values(targets)) await expect(settings.getByTitle(path, { exact: true })).toBeVisible()
  await btn('外观', settings).click()
  await page.getByLabel('界面语言').selectOption('en-US')
  await btn('AI models').click()
  await btn('High-detail models').click()
  await page.setViewportSize({ width: 1024, height: 668 })
  await choose([defaults.models])
  await btn('Change folder for Vision models').click()
  const confirm = page.getByRole('dialog', { name: 'Move downloaded models to the new folder?' })
  await expect(confirm.getByRole('button')).toHaveText(['Cancel', 'Don’t move', 'Move models'])
  for (const node of await page.locator('.is-folder-grid, .is-model-migration, .modal-content').all())
    assert.ok(await node.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await btn('Cancel', confirm).click()
  await expect(confirm).toBeHidden()
  await page.keyboard.press('Escape')
})

for (const path of [...Object.values(defaults), ...Object.values(targets)])
  assert.equal(await readFile(join(path, sample), 'utf8'), sentinel)

const legacy = await workspace('legacy')
const root = join(legacy.work, 'ComfyUI')
const linked = join(root, 'models')
const replacement = join(legacy.work, '千问模型')
const settingsFile = join(legacy.profile, 'generation.json')
const face = definition('face')
const broken = join(legacy.profile, 'models', face.file)
const standard = manifest.find((row) => row.id === 'standard')
const shared = join(linked, standard.folder, standard.file)
async function checkShared() {
  assert.equal((await stat(shared)).size, standard.bytes)
  const file = await open(shared, 'r')
  try {
    const prefix = Buffer.alloc(Buffer.byteLength(sentinel))
    const { bytesRead } = await file.read(prefix, 0, prefix.length, 0)
    assert.equal(bytesRead, prefix.length)
    assert.equal(prefix.toString(), sentinel)
  } finally {
    await file.close()
  }
}
await mkdir(join(linked, standard.folder), { recursive: true })
await mkdir(replacement)
// Keep the descriptor of our exclusively created fixture. Even on failure,
// release the multi-GiB padding without reopening a potentially replaced path.
const fixture = await open(shared, 'wx')
try {
  await fixture.writeFile(sentinel)
  await fixture.truncate(standard.bytes)
  await checkLegacyUpgrade()
} finally {
  try { await fixture.truncate(Buffer.byteLength(sentinel)) }
  finally { await fixture.close() }
}
assert.equal(await readFile(shared, 'utf8'), sentinel)

async function checkLegacyUpgrade() {
  await writeFile(broken, sentinel, { flag: 'wx' })
  await writeFile(settingsFile, JSON.stringify({ external: linked }), { flag: 'wx' })

  await session(legacy, async ({ app, page, btn, screenshot, choose }) => {
    const settings = await openSettings(page)
    await btn('常用模型', settings).click()
    await expect(settings.getByTitle(linked, { exact: true })).toBeVisible()
    await expect(page.locator('.is-model-migration')).toHaveCount(0)
    assert.equal((await page.evaluate(() => window.imageStride.modelLocations())).diffusion, linked)
    await screenshot('qwen-upgraded-settings')
    await btn('自定义或导入', settings).click()
    const center = page.locator('.model-center')
    const row = center.locator('[data-model=face]')
    const remove = btn('移除' + face.name, row)
    await expect(row.locator('.mc-state')).toHaveText('已损坏')
    await expect(remove).toBeVisible()
    await expect(btn('下载' + face.name, row)).toBeVisible()
    await expect(btn('导入' + face.name, row)).toBeVisible()
    await expect(row.locator('.mc-main')).toBeInViewport()
    await screenshot('vision-damaged')
    await app.evaluate(({ dialog }) => {
      globalThis.removals = []
      dialog.showMessageBox = async (_window, { buttons }) => {
        globalThis.removals.push(buttons)
        return { response: globalThis.removals.length === 1 ? 0 : 1 }
      }
    })
    await remove.click()
    await expect.poll(() => app.evaluate(() => globalThis.removals)).toEqual([['取消', '移除']])
    assert.equal(await readFile(broken, 'utf8'), sentinel)
    await remove.click()
    await expect(row.locator('.mc-state')).toHaveText('未安装')
    await expect(remove).toHaveCount(0)
    await assert.rejects(readFile(broken), { code: 'ENOENT' })
    await btn('生成模型', center).click()
    const generation = center.locator('.qgm')
    await expect(generation.locator('.qgm-file')).toHaveCount(3)
    await expect(generation).not.toContainText('旧版关联模型库')
    await expect(generation).not.toContainText(linked)
    await expect(btn('取消关联', generation)).toHaveCount(0)
    await expect(btn('复用已有模型库', generation)).toHaveCount(0)
    // A matching filename and sparse length identify the folder, never a verified model.
    await generation.getByRole('button', { name: /标准 · INT8/ }).click()
    await expect(generation.locator('.qgm-file [data-state=available]')).toHaveCount(1)
    await expect(generation.locator('.qgm-file .qgm-clean')).toHaveCount(0)
    await screenshot('qwen-upgraded')
    await btn('返回设置', center).click()
    await choose([replacement])
    await btn('更改千问生成模型存储位置', settings).click()
    await btn('不迁移').click()
    await expect(settings.getByTitle(replacement, { exact: true })).toBeVisible()
    await btn('生成模型', settings).click()
    await generation.getByRole('button', { name: /标准 · INT8/ }).click()
    await expect(generation.locator('.qgm-file [data-state=missing]')).toHaveCount(3)
    await expect(btn('取消关联', generation)).toHaveCount(0)
    await checkShared()
  })
  await session(legacy, async ({ page, btn }) => {
    const settings = await openSettings(page)
    await btn('常用模型', settings).click()
    await expect(settings.getByTitle(replacement, { exact: true })).toBeVisible()
    await expect(settings.getByTitle(linked, { exact: true })).toHaveCount(0)
    await checkShared()
  })
}
console.log('独立目录、迁移确认、取消、冲突、重启、中英文、原片保护、受损模型移除及旧版千问路径升级通过')
