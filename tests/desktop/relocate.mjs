// Move only the self-created temporary fixture folder, never a project or
// a source directory outside this workspace. Use native dialog stubs only in
// the isolated test instance.
import assert from 'node:assert/strict'
import { mkdir, writeFile, readFile, realpath, rename } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { PNG } from 'pngjs'
import { expect, session, workspace } from './session.mjs'

const ctx = await workspace('relocate')
const work = await realpath(ctx.work)
const old = join(work, 'old'),
  moved = join(work, 'moved'),
  wrong = join(work, 'unrelated')
const names = ['window.png', 'glass.png']
const copy = 'window_副本.png'
const sample = (c) => {
  const png = new PNG({ width: 270, height: 180 })
  for (let p = 0; p < png.data.length; p += 4) png.data.set([c, (p / 4) % 207, 115, 255], p)
  return PNG.sync.write(png)
}
const originals = [sample(98), sample(159)]
await mkdir(old)
await mkdir(wrong)
for (const [i, name] of names.entries()) await writeFile(join(old, name), originals[i])
await writeFile(join(wrong, names[0]), originals[1])
const frame = (page, name) => expect(page.locator('.isv-meta')).toContainText(name)
const click = (btn, page, name) => btn(name, page.locator('.fs-root')).click()
const save = (page) => expect(page.getByText('已保存到本机', { exact: true })).toBeVisible()
let adjusted, other
await session(ctx, async ({ page, btn, choose, numeric, digest }) => {
  await choose(names.map((name) => join(old, name)))
  await btn('导入', page.locator('.tools')).click()
  await frame(page, names[0])
  await numeric('曝光', 0.5)
  await save(page)
  adjusted = await digest()
  await btn(names[0], page.locator('.fs-root')).click({ button: 'right' })
  await page.getByRole('menuitem', { name: '创建虚拟副本' }).click()
  await frame(page, copy)
  await save(page)
  await click(btn, page, names[1])
  await frame(page, names[1])
  other = await digest()
  assert.notEqual(other, adjusted)
  await click(btn, page, 'IMG_3023.JPG')
  await frame(page, 'IMG_3023.JPG')
  await save(page)
})
assert.equal(relative(work, await realpath(old)), 'old')
assert.equal(relative(work, moved), 'moved')
await rename(old, moved)
await session(ctx, async ({ app, page, btn, digest, choose, screenshot }) => {
  await click(btn, page, names[0])
  const locate = btn('重新定位')
  const error = page.locator('.missing-original [role=alert]')
  await expect(locate).toBeVisible()
  await expect(page.locator('.missing-original b')).toHaveText(names[0])
  await screenshot('locate')
  await btn('重新读取').click()
  await expect(locate).toBeVisible()
  await choose([join(wrong, names[0])])
  await locate.click()
  await expect(error).toBeVisible()
  assert.ok(!(await error.innerText()).includes(work))
  await expect(page.locator('.isv-photo')).toHaveCount(0)
  await app.evaluate(({ dialog }) => {
    dialog.showMessageBox = async (...args) => {
      const config = args.at(-1)
      const index = config.buttons.indexOf('重新定位')
      if (index < 0 || !config.checkboxLabel?.includes('同目录') || config.checkboxChecked !== false)
        throw Error('未出现默认关闭的批量找回选项')
      return { response: index, checkboxChecked: true }
    }
  })
  await choose([join(moved, names[0])])
  await locate.click()
  await frame(page, names[0])
  await expect.poll(digest).toBe(adjusted)
  for (const [name, expected] of [
    [copy, adjusted],
    [names[1], other],
  ]) {
    await click(btn, page, name)
    await frame(page, name)
    await expect.poll(digest).toBe(expected)
  }
  await save(page)
})
await session(ctx, async ({ page, btn, digest }) => {
  await frame(page, names[1])
  assert.equal(await digest(), other)
  await click(btn, page, names[0])
  await frame(page, names[0])
  await expect.poll(digest).toBe(adjusted)
})
for (const [i, name] of names.entries()) assert.deepEqual(await readFile(join(moved, name)), originals[i])
assert.deepEqual(await readFile(join(wrong, names[0])), originals[1])
console.log('同名误选已拦截，原片、编辑、同目录第二张和虚拟副本找回并重开核对通过')
