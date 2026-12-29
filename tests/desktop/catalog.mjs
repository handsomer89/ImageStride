// node tests/desktop/catalog.mjs -   (or the path to the Windows build)
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { readCatalog } from '../../desktop/catalog-rows.cjs'
import { DatabaseSync } from 'node:sqlite'
import { expect, session, workspace } from './session.mjs'

const ctx = await workspace('catalog')
let dbPath
const first = 'IMG_3021.JPG'
const last = 'IMG_3033.JPG'
const saved = (page) => expect(page.getByText('已保存到本机', { exact: true })).toBeVisible()
let preview

// Create a long filmstrip from the bundled samples. Every copy is made by the editor.
await session(ctx, async ({ page, btn, numeric, digest }) => {
  const film = page.locator('.fs-root')
  await btn(last, film).click()
  await numeric('曝光', -0.4)
  await btn(first, film).click()
  await numeric('曝光', 0.25)
  await btn(first, film).click()
  await page.keyboard.press('p')
  await page.keyboard.press('6')
  await saved(page)
  preview = await digest()
  for (const count of [26, 52]) {
    await page.keyboard.press('Control+a')
    await page.keyboard.press('Control+Shift+Quote')
    await expect(film.locator('.fs-item')).toHaveCount(count)
  }
  await btn(first, film).click()
  await expect.poll(digest).toBe(preview)
  await saved(page)
})

const index = new DatabaseSync(join(ctx.profile, 'library.sqlite3'), { readOnly: true })
dbPath = index.prepare('SELECT file FROM project_index_v1 WHERE id=?').get('demo').file
index.close()
function snapshot() {
  const db = new DatabaseSync(dbPath, { readOnly: true })
  try {
    const { total } = db.prepare('SELECT total FROM saves').get()
    const { projects, active } = readCatalog(db).library
    return { total, photos: projects.find((p) => p.id === active).photos }
  } finally {
    db.close()
  }
}

await session(ctx, async ({ page, btn, digest, numeric }) => {
  const film = page.locator('.fs-root')
  // Instrument only this disposable open document. Project opening itself
  // rejects externally supplied triggers.
  const db = new DatabaseSync(dbPath)
  try {
    db.exec(`
      CREATE TABLE saves (total INTEGER NOT NULL);
      INSERT INTO saves VALUES(0);
      CREATE TRIGGER countSave AFTER UPDATE ON catalog BEGIN UPDATE saves SET total = total + 1; END;
    `)
  } finally { db.close() }
  const current = film.locator('.fs-item[data-current=true]')
  const alpha = (button) => button.locator('canvas').evaluate((c) =>
    c.getContext('2d').getImageData(c.width >> 1, c.height >> 1, 1, 1).data[3],
  )
  await expect.poll(digest).toBe(preview)
  await expect(current.locator('.fs-favorite')).toHaveAttribute('aria-pressed', 'true')
  await expect(current.getByTitle('红色标')).toBeVisible()
  await expect.poll(() => alpha(btn(first, film))).toBe(255)
  const visible = film.locator('.fs-photo img[src^="stride://editor/thumbnail/"]')
  await expect(visible.first()).toBeVisible()
  const far = btn('IMG_3032.JPG', film).locator('img')
  assert.equal(await far.getAttribute('src'), null)
  assert.equal(await alpha(btn(last, film)), 0)
  await btn(last, film).scrollIntoViewIfNeeded()
  await expect.poll(() => alpha(btn(last, film))).toBe(255)
  await expect.poll(() => far.evaluate((img) => img.naturalWidth)).toBeGreaterThan(0)
  await btn(first, film).click()
  await btn('返回主页').click()
  const home = page.locator('.project-home')
  await expect.poll(() => alpha(home.locator('article[data-current=true] .cover'))).toBe(255)
  await btn('返回修图', home).click()
  await btn('智能挑图', film).click()
  const culling = page.getByRole('dialog', { name: '智能挑图' })
  await expect(culling.locator('.cull-detail')).toHaveCount(52)
  await expect(culling.getByText('无法分析', { exact: true })).toHaveCount(0)
  await btn('取消', culling).click()
  await saved(page)
  assert.equal(snapshot().total, 0, '重开、滚动和重新点选当前照片无需重写图库')

  await btn(last, film).click({ button: 'right' })
  await page.getByRole('menuitem', { name: '移出项目', exact: true }).click()
  await btn('确认移出').click()
  await expect(film.locator('.fs-item')).toHaveCount(51)
  await saved(page)
  assert.equal(snapshot().total, 1, '移出照片仅提交一次')
  await numeric('曝光', 0.65)
  await saved(page)
})
const { photos } = snapshot()
assert.equal(photos.length, 51)
assert.ok(!photos.some((p) => p.name === last))
assert.equal(photos.find((p) => p.name === first).edit.values.exposure, 0.65)
console.log('重启恢复像素与标记、未修改不写库、滚动按需绘制及移出后继续编辑通过')
