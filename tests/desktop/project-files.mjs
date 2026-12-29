// Run after build:editor. Optionally set IMAGESTRIDE_TEST_VOLUME to a second,
// writable volume. Only the generated fixtures below are moved or copied.
import assert from 'node:assert/strict'
import { cp, mkdir, mkdtemp, readFile, readdir, realpath, rename, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { PNG } from 'pngjs'
import { expect, session, workspace, openSettings } from './session.mjs'

const ctx = await workspace('project-files')
const work = await realpath(ctx.work)
const album = join(work, 'album')
const a = join(album, 'Morning'), b = join(album, 'Evening')
const personal = join(work, 'Projects')
const volume = process.env.IMAGESTRIDE_TEST_VOLUME
  ? await mkdtemp(join(await realpath(process.env.IMAGESTRIDE_TEST_VOLUME), 'ImageStride-test-'))
  : work
const relocated = join(volume, 'Travel')
const initial = join(a, 'Coast.isproject')
const backup = join(personal, 'Backup.isproject')
for (const folder of [a, b, personal]) await mkdir(folder, { recursive: true })
const sources = [join(a, 'Coast.png'), join(a, 'Forest.png'), join(b, 'River.png')]
const fixtures = []
for (const [i, file] of sources.entries()) {
  const png = new PNG({ width: 300, height: 180 })
  for (let y = 0; y < png.height; ++y)
    for (let x = 0; x < png.width; ++x)
      png.data.set([35 + 53 * i, 70 + x / 2, 65 + y, 255], (y * png.width + x) * 4)
  fixtures.push(PNG.sync.write(png))
  await writeFile(file, fixtures[i])
}

function count(file) {
  const db = new DatabaseSync(file, { readOnly: true })
  try { return db.prepare('SELECT count(*) AS n FROM photos').get().n }
  finally { db.close() }
}

let reference
await session(ctx, async ({ app, page, btn, choose, screenshot, numeric, digest }) => {
  // Send disk-backed files through Chromium's drag and drop path. The app
  // resolves them with webUtils.getPathForFile as on a drop from a file manager.
  const cdp = await page.context().newCDPSession(page)
  async function drop(files) {
    const data = { items: [], files, dragOperationsMask: 1 }
    const send = (type, x) => cdp.send('Input.dispatchDragEvent', { type, x, y: 390, data })
    await send('dragEnter', 420)
    await send('dragOver', 421)
    // React mounts the full-window drop target after the first dragover.
    await expect(page.locator('.studio > .blocker')).toBeVisible({ timeout: 5000 })
    await send('dragOver', 425)
    await send('dragOver', 430)
    await send('drop', 430)
  }
  const home = page.locator('.project-home')
  const create = page.getByRole('dialog', { name: '新建项目' })
  const title = create.getByLabel('项目名称')
  const folder = btn('保存位置', create)
  const openHome = async () => {
    await page.locator('.home-button').click()
    await expect(home).toBeVisible()
  }
  async function proposal(files, name, directory) {
    await drop(files)
    await expect(title).toHaveValue(name, { timeout: 8000 })
    await expect(folder).toHaveText(directory)
  }
  const saved = () => expect(page.locator('.head-right .local')).toHaveText('已保存到本机')
  async function submit(total) {
    await btn('创建项目', create).click()
    await expect(home).toBeHidden()
    await expect(page.locator('.fs-photo')).toHaveCount(total)
    await saved()
  }
  const settings = await openSettings(page)
  await btn('高级设置', settings).click()
  await choose([personal])
  await btn('默认项目目录', settings).click()
  await expect(btn('默认项目目录', settings)).toHaveAttribute('title', personal)
  await screenshot('project-settings')
  await page.keyboard.press('Escape')

  await openHome()
  await proposal(sources.slice(0, 2), 'Coast', a)
  await submit(2)
  assert.equal(count(initial), 2)
  await numeric('曝光', 0.35)
  await saved()
  reference = await digest()
  await drop([b])
  await expect(page.locator('.fs-photo')).toHaveCount(3, { timeout: 8000 })
  await expect(create).toHaveCount(0)
  await saved()
  assert.equal(count(initial), 3)
  assert.deepEqual(await readdir(b), ['River.png'])

  await openHome()
  await proposal([sources[0]], 'Coast (2)', a)
  await btn('取消', create).click()
  await expect(create).toBeHidden()
  assert.equal((await readdir(a)).filter(n => n.endsWith('.isproject')).length, 1)
  await app.evaluate(({ dialog }, filePath) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath })
  }, backup)
  await home.locator('[data-current=true]').getByTitle('项目文件操作').click()
  await btn('备份项目', home).click()
  await expect(page.locator('.notice')).toHaveText('项目已备份')
  assert.equal(count(backup), 3)

  await proposal([b], 'Evening', b)
  await title.fill('Sunset')
  await choose([personal])
  await folder.click()
  await expect(folder).toHaveText(personal)
  await submit(1)
  assert.equal(count(join(personal, 'Sunset.isproject')), 1)
  await openHome()
  await proposal([b, a], 'Evening', album)
  await submit(3)
  assert.equal(count(join(album, 'Evening.isproject')), 3)
  await openHome()
  await proposal([sources[1], sources[2]], 'Forest', personal)
  await btn('取消', create).click()
  await expect(create).toBeHidden()

  await btn('打开项目「Sunset」', home).click()
  await expect(home).toBeHidden()
  await openHome()

  // Keep the original data, but make all saved absolute paths unavailable.
  await cp(album, relocated, { recursive: true, force: false, errorOnExist: true })
  await rename(album, album + '-offline')
  const moved = join(relocated, 'Morning', 'Coast.isproject')
  await choose([moved])
  await home.locator('article').filter({ hasText: 'Coast' }).getByTitle('项目文件操作').click()
  await btn('定位项目文件', home).click()
  await expect(home).toBeHidden({ timeout: 8000 })
  await btn('Coast.png', page.locator('.fs-root')).click()
  await expect.poll(digest).toBe(reference)
  await expect(page.getByRole('slider', { name: '曝光', exact: true })).toHaveValue('0.35')
  await saved()
  await openHome()
  await expect(home.getByText('项目文件缺失', { exact: true })).toBeVisible()
  await screenshot('missing-project')
  await btn('返回修图', home).click()
  await cdp.detach()
})

await session(ctx, async ({ page, btn, digest, choose, screenshot }) => {
  await expect.poll(digest).toBe(reference)
  const settings = await openSettings(page)
  await btn('高级设置', settings).click()
  await expect(btn('默认项目目录', settings)).toHaveAttribute('title', personal)
  await btn('外观', settings).click()
  await settings.getByLabel('界面语言').selectOption('en-US')
  await page.keyboard.press('Escape')
  await page.locator('.home-button').click()
  const home = page.locator('.project-home')
  await expect(btn('Open project file', home)).toBeVisible()
  await expect(home.getByText('Project file missing', { exact: true })).toBeVisible()
  await screenshot('projects-english')
  await btn('New project', home).click()
  const dialog = page.getByRole('dialog', { name: 'New project' })
  await expect(dialog.getByLabel('Project name')).toHaveValue('New project')
  await expect(btn('Save location', dialog)).toHaveText(personal)
  await expect(btn('Create project', dialog)).toBeEnabled()
  await screenshot('new-project-english')
  await btn('Cancel', dialog).click()
  await choose([join(relocated, 'Evening.isproject')])
  await btn('Open project file', home).click()
  await expect(home).toBeHidden()
  await expect(page.locator('.fs-photo')).toHaveCount(3)
  await expect(page.locator('.isv-photo canvas')).toBeVisible()
})
for (const [i, file] of sources.entries()) {
  assert.deepEqual(await readFile(file.replace(album, relocated)), fixtures[i])
  assert.deepEqual(await readFile(file.replace(album, album + '-offline')), fixtures[i])
}
console.log('照片、文件夹拖入，追加、默认位置、改名、备份、移位恢复、重开、英文界面通过',
  { separateVolume: (await stat(work)).dev !== (await stat(relocated)).dev })
