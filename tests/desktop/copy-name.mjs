// node tests/desktop/copy-name.mjs [path/to/ImageStride.exe]
// Isolated built-in practice image only. No external image, camera or model is needed.
import assert from 'node:assert/strict'
import { mkdir, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, session, workspace } from './session.mjs'

const ctx = await workspace('copy-name')
const original = 'IMG_3023.JPG'
const first = 'IMG_3023_副本.JPG'
const trial = '影调试片.JPG'
const final = '红幕双人精修.JPG'
const jpeg = '红幕双人精修_精修.jpg'
let edited

async function saved(page) {
  const state = await page.evaluate(async () => {
    const library = await window.imageStride.load()
    const project = library?.projects.find((item) => item.id === library.active)
    if (project?.id !== 'demo') return
    return project.photos
      .filter((p) => p.sample === -1)
      .map((p) => ({
        id: p.id,
        parent: p.copyOf,
        name: p.name,
        source: p.sourceName,
        exposure: p.edit.values.exposure,
        exported: !!p.exported,
      }))
  })
  assert.ok(state, '只能使用内置练习项目')
  return state
}

await session(ctx, async ({ page, btn, digest, numeric, choose, screenshot, work }) => {
  const film = page.locator('.fs-root')
  const photo = (name) => btn(name, film)
  const menu = page.locator('.fs-menu')
  const action = (name) => menu.getByRole('menuitem', { name, exact: true })
  const dialog = page.getByRole('dialog', { name: '重命名副本' })
  const input = dialog.getByRole('textbox', { name: '副本名称' })
  const ok = btn('确认重命名', dialog)
  const key = (name) => page.keyboard.press(name)
  const open = async (name) => {
    await photo(name).click({ button: 'right' })
    await expect(action('重命名副本')).toBeInViewport()
    await action('重命名副本').click()
    await expect(input).toBeFocused()
    await expect(input).toHaveValue(name.slice(0, -4))
    await expect(dialog.getByText('.JPG', { exact: true })).toBeVisible()
    await expect(ok).toBeDisabled()
  }
  await expect(page.getByText('已保存到本机', { exact: true })).toBeVisible()
  await expect(page.locator('.isv-meta')).toContainText(original)
  const [source] = await saved(page)
  assert.equal(source.name, original)
  const before = await digest()

  await photo(original).click({ button: 'right' })
  await expect(action('重命名副本')).toHaveCount(0)
  await action('创建虚拟副本').click()
  await expect(photo(first)).toHaveAttribute('aria-pressed', 'true')
  await numeric('曝光', 0.27)
  await expect.poll(digest).not.toBe(before)
  edited = await digest()
  await page.setViewportSize({ width: 1024, height: 668 })
  await open(first)
  for (const invalid of ['', '  ', '../相册', 'NUL', 'a\\b', 'IMG_3023', 'img_3022', '试片.jpg', '晚宴.']) {
    await input.fill(invalid)
    await expect(dialog.getByRole('alert')).toBeVisible()
    await expect(ok).toBeDisabled()
  }
  await input.fill('影调试片')
  await expect(ok).toBeEnabled()
  await expect(dialog).toBeInViewport({ ratio: 1 })
  assert.ok(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await screenshot('filmstrip-rename')
  await input.press('Enter')
  await expect(dialog).toHaveCount(0)
  await expect(photo(trial)).toHaveAttribute('aria-pressed', 'true')
  await expect.poll(digest).toBe(edited)
  // A later copy now occupies the previous name. The failed undo must not
  // move the cursor or rename the other copy. Removing it frees the name.
  await photo(original).click({ button: 'right' })
  await action('创建虚拟副本').click()
  await expect(photo(first)).toHaveAttribute('aria-pressed', 'true')
  await expect(btn('撤销')).toBeDisabled()
  await photo(trial).click()
  await key('Control+z')
  await expect(page.locator('.notice')).toContainText('已被占用')
  await expect(photo(trial)).toHaveAttribute('aria-pressed', 'true')
  await photo(first).click({ button: 'right' })
  await action('移出项目').click()
  await btn('确认移出').click()
  await expect(photo(first)).toHaveCount(0)
  await key('Control+z')
  await expect(photo(first)).toBeVisible()
  await expect.poll(digest).toBe(edited)
  await key('Control+y')
  await expect(photo(trial)).toBeVisible()
  await key('F2')
  await expect(input).toBeFocused()
  await input.fill('不要保存')
  await key('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(photo(trial)).toBeVisible()

  // In the gallery, rename the second of two selected photos without moving the primary selection.
  await key('Control+g')
  await expect(film).toHaveClass(/fs-gallery/)
  await photo(original).click()
  await photo(trial).click({ modifiers: ['Control'] })
  await open(trial)
  await input.fill('红幕双人精修')
  await ok.click()
  await expect(dialog).toHaveCount(0)
  await expect(photo(final)).toHaveAttribute('aria-pressed', 'true')
  await expect(btn(original, film.locator('.fs-item[data-current=true]'))).toBeVisible()
  await expect(film.locator('.fs-item[data-selected=true]')).toHaveCount(2)
  await key('Control+e')
  const output = page.getByRole('dialog', { name: '导出照片' })
  const previews = output.getByRole('group', { name: '批量命名预览' })
  await expect(previews).toContainText(jpeg)
  await expect(previews).toContainText('IMG_3023_精修.jpg')
  await key('Escape')
  await expect(output).toHaveCount(0)

  await photo(final).dblclick()
  await expect(page.locator('.isv-meta')).toContainText(final)
  await key('i')
  const info = page.getByRole('region', { name: '照片信息' })
  await expect(info.getByText(final, { exact: true })).toBeVisible()
  await expect(info.getByText(original, { exact: true })).toBeVisible()
  await key('i')
  await expect(info).toHaveCount(0)
  const folder = join(work, 'output')
  await mkdir(folder)
  await choose([folder])
  await page.locator('.export-action').click()
  await expect(output.locator('.ex-filename')).toHaveText(jpeg)
  await btn('选择文件夹', output).click()
  await btn('导出 1 张', output).click()
  await btn('完成', output).click()
  assert.deepEqual(await readdir(folder), [jpeg])
  await expect.poll(async () => (await saved(page))[1]?.exported).toBe(true)
  const [untouched, copy] = await saved(page)
  assert.deepEqual(untouched, source)
  assert.equal(copy.parent, source.id)
  assert.equal(copy.source, original)
  assert.equal(copy.name, final)
  assert.equal(copy.exposure, 0.27)
})

await session(ctx, async ({ page, btn, digest }) => {
  const film = page.locator('.fs-root')
  await expect(btn(final, film)).toHaveAttribute('aria-pressed', 'true')
  await expect.poll(digest).toBe(edited)
  const [source, copy] = await saved(page)
  assert.equal(source.name, original)
  assert.equal(copy.name, final)
  assert.equal(copy.parent, source.id)
  assert.equal(copy.source, original)
  assert.equal(copy.exported, true)
  await btn(original, film).click()
  await page.keyboard.press('F2')
  await expect(page.getByRole('dialog', { name: '重命名副本' })).toHaveCount(0)
  await expect(page.locator('.isv-meta')).toContainText(original)
})
console.log('虚拟副本命名、单张范围、撤销重做、导出预览与重启检查通过')
