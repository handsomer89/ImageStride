// Real application startup, real second-instance forwarding and real disk
// changes in disposable folders. File arguments exercise the app, not OS associations.
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { watch } from 'node:fs'
import { cp, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { PNG } from 'pngjs'
import { editorArgs } from './accept-agreement.mjs'
import { expect, root, session, workspace } from './session.mjs'

const ctx = await workspace('project-startup')
const home = { ...ctx, startAtHome: true }
const dir = join(ctx.work, '旅拍 Album')
await mkdir(dir)
const file = join(dir, 'Harbour.png')
const project = join(dir, 'Harbour.isproject')
const photo = new PNG({ width: 320, height: 200 })
for (let i = 0; i < photo.data.length; i += 4)
  photo.data.set([35 + i / 1300, 32 + (i % 1280) / 6, 210 - i / 1500, 255], i)
const original = PNG.sync.write(photo)
await writeFile(file, original)

async function idle(page) {
  await expect(page.locator('.project-home')).toBeVisible()
  await expect(page.locator('.topbar, .empty, .work, .projects, .fs-photo')).toHaveCount(0)
  await expect(page.getByRole('button', { name: '返回修图', exact: true })).toHaveCount(0)
  const snapshot = await page.evaluate(() => window.imageStride.load('workspace'))
  assert.ok(snapshot.projectFiles.standby)
  assert.equal(snapshot.active, '')
  assert.ok(snapshot.projects.every(p => p.summary && !p.photos.length))
  assert.equal(snapshot.editAssetsV1, undefined)
  assert.deepEqual(await page.evaluate(() => performance.getEntriesByType('resource')
    .filter(r => r.name.includes('/photo/')).map(r => r.name)), [])
  return snapshot
}

let expected, projectId, demo
await session(home, async ({ agreementShown, page, btn, screenshot, choose, numeric, digest }) => {
  assert.ok(agreementShown)
  const snapshot = await idle(page)
  assert.equal(snapshot.projects.length, 0)
  const folder = snapshot.projectFiles.directory
  assert.match(relative(ctx.work, folder), /^documents-[^/\\]+[/\\]/, '默认项目目录应隔离在本次测试中')
  const prior = await readdir(folder)
  await expect(btn('打开项目「夏日原野」')).toBeVisible()
  await screenshot('first-start')
  await btn('设置').click()
  await expect(page.getByRole('dialog', { name: '设置', exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  const dialog = page.getByRole('dialog', { name: '新建项目' })
  for (const [source, label, title] of [[dir, '文件夹导入', '旅拍 Album'], [file, '照片导入', 'Harbour']]) {
    await choose([source])
    await btn(label).click()
    await expect(dialog.getByLabel('项目名称')).toHaveValue(title)
    await expect(btn('保存位置', dialog)).toHaveText(dir)
    await btn('取消', dialog).click()
    await expect(dialog).toBeHidden()
    assert.deepEqual(await readdir(dir), ['Harbour.png'])
    assert.deepEqual(await readdir(folder), prior)
  }
  await choose([file])
  await btn('照片导入').click()
  await btn('创建项目', dialog).click()
  await expect(page.locator('.isv-photo canvas')).toBeVisible()
  await numeric('曝光', 0.4)
  await expect(page.locator('.head-right .local')).toHaveText('已保存到本机')
  expected = await digest()
  const current = await page.evaluate(() => window.imageStride.load('workspace'))
  projectId = current.active
  assert.equal(current.projects.length, 1)
  assert.ok(current.presets.length)
  assert.deepEqual(await readdir(folder), prior)
})

const lockEvents = []
const watcher = watch(dir, (_, name) => { if (name?.endsWith('.lock')) lockEvents.push(name) })
try {
  await session(home, async ({ page, btn, screenshot, app }) => {
    const snapshot = await idle(page)
    assert.equal(snapshot.projects.length, 1)
    assert.equal(snapshot.projects[0].id, projectId)
    await expect(page.locator('.cover img').first()).toHaveJSProperty('complete', true)
    await screenshot('return-start')
    await btn('最近打开').click()
    await expect(btn('打开项目「Harbour」')).toBeVisible()
    await expect(btn('打开项目「夏日原野」')).toHaveCount(0)
    await btn('本地项目').click()
    assert.deepEqual(lockEvents, [])
    await btn('打开项目「夏日原野」').click()
    await expect(page.locator('.fs-photo')).toHaveCount(13)
    await expect(page.locator('.isv-photo canvas')).toBeVisible()
    const path = await app.evaluate(({ app }) => app.getPath('exe'))
    const args = editorArgs(ctx.profile, process.argv[2], [project])
    // Match Playwright's isolated Linux process, including on hosts without
    // a setuid helper. Never change the flags of a sandboxed primary.
    if (process.platform === 'linux' && app.process().spawnargs.includes('--no-sandbox'))
      args.unshift('--no-sandbox')
    const db = new DatabaseSync(join(ctx.profile, 'library.sqlite3'), { readOnly: true })
    try { demo = db.prepare('SELECT file FROM project_index_v1 WHERE id=?').get('demo').file }
    finally { db.close() }
    await promisify(execFile)(path, args, { cwd: root, timeout: 45000 })
    await expect(page.locator('.isv-meta')).toContainText('Harbour.png')
    await expect(page.locator('.fs-photo')).toHaveCount(1)
    await page.locator('button.project').click()
    await expect(page.locator('.projects button')).toHaveCount(2)
    await page.keyboard.press('Escape')
  })
} finally { watcher.close() }

const other = await workspace('open-project')
await session({ ...other, files: [project] }, async ({ agreementShown, page, digest }) => {
  assert.ok(agreementShown)
  await expect(page.locator('.project-home, .projects')).toHaveCount(0)
  await expect.poll(digest).toBe(expected)
  assert.equal((await page.evaluate(() => window.imageStride.load())).active, projectId)
})

const volume = process.env.IMAGESTRIDE_TEST_VOLUME
  ? await mkdtemp(join(await realpath(process.env.IMAGESTRIDE_TEST_VOLUME), 'ImageStride-start-')) : ctx.work
const moved = join(volume, '移位 Moved')
await cp(dir, moved, { recursive: true })
await rename(dir, dir + '-offline')
const relocated = join(moved, 'Harbour.isproject')
// The second profile still knows the old absolute path. Opening the moved
// file explicitly should reconnect it without visiting Home or duplicating it.
await session({ ...other, files: [relocated] }, async ({ page, digest }) => {
  await expect(page.locator('.project-home, .projects')).toHaveCount(0)
  await expect.poll(digest).toBe(expected)
  const current = await page.evaluate(() => window.imageStride.load('workspace'))
  assert.equal(current.active, projectId)
  assert.equal(current.projects.length, 1)
})
await session(home, async ({ page, btn, choose, digest, screenshot }) => {
  const snapshot = await idle(page)
  assert.equal(snapshot.projects.find(p => p.id === projectId).summary.missing, true)
  const card = page.locator('.project-grid article').filter({ hasText: 'Harbour' })
  await expect(card.getByText('项目文件缺失')).toBeVisible()
  await card.getByTitle('项目文件操作').click()
  await screenshot('locate-project')
  await choose([relocated])
  await btn('定位项目文件').click()
  await expect.poll(digest).toBe(expected)
})
// A direct launch with another file must ignore the previous selection.
await session({ ...ctx, files: [demo] }, async ({ page }) => {
  await expect(page.locator('.project-home, .projects')).toHaveCount(0)
  await expect(page.locator('.fs-photo')).toHaveCount(13)
})
await rm(relocated)
await session(home, async ({ page, btn, app, screenshot }) => {
  await idle(page)
  const card = page.locator('.project-grid article').filter({ hasText: 'Harbour' })
  await expect(card.getByText('项目文件缺失')).toBeVisible()
  await screenshot('missing-project')
  await card.getByTitle('移至回收站').click()
  await expect(card).toHaveCount(0)
  await btn('回收站').click()
  await card.getByTitle('项目文件操作').click()
  await screenshot('remove-missing')
  await app.evaluate(({ dialog }) => {
    dialog.showMessageBox = async (_, options) => {
      if (options.message !== '从本机列表移出项目？') throw Error(options.message)
      return { response: 1 }
    }
  })
  await btn('移出列表').click()
  await expect(card).toHaveCount(0)
  await expect(page.getByText('回收站为空')).toBeVisible()
})
assert.deepEqual(await readFile(join(moved, 'Harbour.png')), original)
assert.deepEqual(await readFile(join(dir + '-offline', 'Harbour.png')), original)
assert.deepEqual(await readdir(moved), ['Harbour.png'])
console.log('首次与重复启动、按需示例、无自动锁、取消导入、文件参数冷启动与二次进程、异地定位和移出列表通过')
