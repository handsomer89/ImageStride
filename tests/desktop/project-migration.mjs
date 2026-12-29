// Exercise the editor's real legacy catalog path, including both confirmations.
// All files are test-owned and only native pickers/confirmation responses are stubbed.
import assert from 'node:assert/strict'
import { mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { PNG } from 'pngjs'
import { openLibrary } from '../../desktop/library.cjs'
import { blank } from '../../src/core/model.ts'
import { expect, session, workspace } from './session.mjs'

const ctx = await workspace('migration')
const directory = join(ctx.work, 'Projects')
await mkdir(directory)
await mkdir(ctx.profile, { recursive: true })
const index = join(ctx.profile, 'library.sqlite3')
const legacy = openLibrary(index, { rawExtensions: [] })
const names = ['海岸', '晨光']
const originals = []
const projects = []
try {
  for (const [i, name] of names.entries()) {
    const png = new PNG({ width: 288, height: 180 })
    for (let y = 0; y < png.height; y++) for (let x = 0; x < png.width; x++)
      png.data.set([60 + 50 * i, 100 + x / 3, 50 + y, 255], (y * png.width + x) * 4)
    const data = PNG.sync.write(png)
    originals.push(data)
    const file = join(ctx.work, name + '.png')
    await writeFile(file, data)
    const [imported] = await legacy.scan([file])
    await legacy.read(imported.id)
    const edit = blank()
    edit.values.exposure = 0.25 + i
    const photo = { ...imported, thumb: 'data:image/png;base64,' + data.toString('base64'),
      width: png.width, height: png.height, edit, favorite: true, exported: false }
    projects.push({ id: 'project-' + i, name, current: photo.id, photos: [photo] })
  }
  await legacy.saveDelta({ deltaV2: true, full: true, packet: {
    active: projects[0].id, projects, presetEdition: 2, presets: [{ name: '午后', values: { contrast: 5 } }],
  } })
} finally { await legacy.close() }

function remaining() {
  const db = new DatabaseSync(index, { readOnly: true })
  try { return db.prepare('SELECT COUNT(*) n FROM photos').get().n }
  finally { db.close() }
}

let expected
await session({ ...ctx, startAtHome: true }, async ({ app, page, btn, choose, screenshot, digest, openDevelop }) => {
  const home = page.locator('.project-home')
  await expect(home.locator('article')).toHaveCount(2)
  await choose([directory])
  await btn('默认项目目录', home).click()
  await expect(btn('默认项目目录', home)).toHaveAttribute('title', directory)
  await screenshot('migration')
  await app.evaluate(({ dialog }) => {
    const responses = [0, 1, 0, 1]
    dialog.showMessageBox = async (_win, options) => {
      if (options.defaultId !== 0 || options.cancelId !== 0) throw Error(options.detail)
      return { response: responses.shift() }
    }
  })
  await btn('迁移旧项目', home).click()
  await expect(btn('迁移旧项目', home)).toBeVisible()
  assert.deepEqual(await readdir(directory), [])
  await btn('迁移旧项目', home).click()
  await expect(btn('释放旧库空间', home)).toBeVisible()
  await screenshot('release-archive')
  assert.equal(remaining(), 2)
  await btn('打开项目「晨光」').click()
  await expect(page.locator('.isv-meta')).toContainText('晨光.png')
  await openDevelop('光线')
  await expect(page.getByRole('slider', { name: '曝光', exact: true })).toHaveValue('1.25')
  expected = await digest()
  await page.locator('button.project').click()
  await expect(page.locator('.projects')).toBeVisible()
  await screenshot('switch-project')
  await page.keyboard.press('Escape')
  await page.locator('.home-button').click()
  await btn('释放旧库空间').click()
  assert.equal(remaining(), 2)
  await btn('释放旧库空间').click()
  await expect(btn('释放旧库空间')).toHaveCount(0)
  assert.equal(remaining(), 0)
  assert.equal((await readdir(directory)).filter(name => name.endsWith('.isproject')).length, 2)
})
await session(ctx, async ({ page, digest }) => {
  await expect(page.locator('.isv-meta')).toContainText('晨光.png')
  await expect.poll(digest).toBe(expected)
  assert.equal(await page.evaluate(async () => (await window.imageStride.load()).presets[0].name), '午后')
})
const moved = directory + '-moved'
await rename(directory, moved)
await session({ ...ctx, startAtHome: true }, async ({ page, digest, choose, btn, screenshot }) => {
  const home = page.locator('.project-home')
  await expect(home.getByText('项目文件缺失', { exact: true })).toHaveCount(2)
  await expect(btn('返回修图', home)).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(home).toBeVisible()
  await screenshot('offline-drive')
  await choose([join(moved, '晨光.isproject')])
  await btn('打开项目文件', home).click()
  await expect(home).toBeHidden()
  await expect.poll(digest).toBe(expected)
})
for (const [i, name] of names.entries()) assert.deepEqual(await readFile(join(ctx.work, name + '.png')), originals[i])
console.log('旧库迁移、确认与取消、释放空间、项目切换、重开像素和个人预设通过')
