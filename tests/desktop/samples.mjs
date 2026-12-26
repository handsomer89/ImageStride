// Import the actual parameter-only package supplied with the local release.
// This test uses independent profiles, the public demo and no generation.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { readFile } from 'node:fs/promises'
import { expect, root, session, workspace } from './session.mjs'

const { version } = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
const dir = join(root, 'release', version, 'samples')
const example = (ext) => join(dir, 'ImageStride-Wedding.' + ext)
const pack = await readFile(example('ispack'), 'utf8')
assert.equal(pack, await readFile(join(root, 'docs/examples/ImageStride-Wedding.ispack'), 'utf8'))
const entries = JSON.parse(pack).entries
const ctx = await workspace('wedding-pack')
await session(ctx, async ({ page, btn, panel, digest, screenshot }) => {
  const unedited = await digest()
  await panel('预设')
  const book = page.locator('.lb-book')
  const picker = book.getByLabel('选择 XMP 或 ISLOOK 预设')
  await picker.setInputFiles(example('ispack'))
  const tiles = book.locator('.look-grid button')
  await expect(tiles).toHaveCount(4)
  for (const { preset } of entries) await expect(btn(preset.name, book)).toBeVisible()
  await page.mouse.move(0, 0)
  assert.equal(await digest(), unedited)
  await screenshot('imported')
  const first = entries[0].preset
  await btn(first.name, book).dblclick()
  await page.mouse.move(0, 0)
  await expect.poll(digest).not.toBe(unedited)
  await panel('调色')
  await expect(page.getByRole('slider', { name: '曝光', exact: true })).toHaveValue(
    String(first.values.exposure),
  )
  await page.keyboard.press('Control+z')
  await expect.poll(digest).toBe(unedited)
  await panel('预设')
  await picker.setInputFiles([example('islook'), example('xmp')])
  await expect(tiles).toHaveCount(6)
  await btn('更多导入方式', book).click()
  await btn('口令导入', book.locator('.lb-popover')).click()
  const dialog = page.locator('.lb-dialog')
  await dialog
    .getByLabel('ImageStride 口令')
    .fill((await readFile(join(dir, 'ImageStride-Wedding-IS1.txt'), 'utf8')).trim())
  await btn('导入到我的', dialog).click()
  await expect(tiles).toHaveCount(10)
  await page.mouse.move(0, 0)
  assert.equal(await digest(), unedited)
  await btn('关闭预设', book).click()
  await btn('生成工作流', page.locator('.tools')).click()
  const gw = page.getByRole('dialog', { name: '生成工作流' })
  for (const name of ['Sky', 'Wardrobe', 'Flower']) {
    const file = join(dir, 'ImageStride-' + name + '.isflow')
    const { workflow } = JSON.parse(await readFile(file, 'utf8'))
    await gw.getByLabel('工作流文件').setInputFiles(file)
    await expect(gw.getByLabel('生成指令')).toHaveValue(workflow.prompt)
    await expect(gw.getByLabel('生成分辨率')).toHaveValue(String(workflow.resolution))
    await expect(gw.locator('.gw-job')).toHaveCount(0)
  }
  await btn('关闭工作流', gw).click()
  assert.equal(await digest(), unedited)
  await expect(page.getByText('已保存到本机', { exact: true })).toBeVisible()
})
await session(ctx, async ({ page, panel, btn }) => {
  await panel('预设')
  const book = page.locator('.lb-book')
  await btn('我的', book).click()
  await expect(book.locator('.look-grid button')).toHaveCount(10)
  console.log('婚宴预设包、单款、XMP、口令和三份生成工作流均已在桌面导入，双击应用、撤销和重开通过')
})
