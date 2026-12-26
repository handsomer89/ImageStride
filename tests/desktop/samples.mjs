// Import the actual parameter-only package supplied with the local release.
// This test uses independent profiles, the public demo and no generation.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { readFile } from 'node:fs/promises'
import { expect, root, session, workspace } from './session.mjs'

const { version } = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
const dir = join(root, 'release', version, 'samples')
const example = (ext) => join(dir, 'ImageStride-Wedding.' + ext)
const portrait = (ext) => join(dir, 'ImageStride-Portrait.' + ext)
const pack = await readFile(example('ispack'), 'utf8')
assert.equal(pack, await readFile(join(root, 'docs/examples/ImageStride-Wedding.ispack'), 'utf8'))
const entries = JSON.parse(pack).entries
const collection = await readFile(portrait('ispack'), 'utf8')
assert.equal(collection, await readFile(join(root, 'docs/examples/ImageStride-Portrait.ispack'), 'utf8'))
const portraits = JSON.parse(collection).entries
assert.equal(portraits.length, 12)
assert.equal(new Set([...entries, ...portraits].map((e) => e.preset.name)).size, 16)
const portraitFirst = portraits[0].preset
const total = 10 + portraits.length * 2 + 1 // wedding imports, portrait pack, portrait code, single ISLOOK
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
  const dialog = page.locator('.lb-dialog')
  async function importCode(filename) {
    await btn('更多导入方式', book).click()
    await btn('口令导入', book.locator('.lb-popover')).click()
    await dialog.getByLabel('ImageStride 口令').fill((await readFile(join(dir, filename), 'utf8')).trim())
    await btn('导入到我的', dialog).click()
    await expect(dialog).toHaveCount(0)
  }
  await importCode('ImageStride-Wedding-IS1.txt')
  await expect(tiles).toHaveCount(10)
  await picker.setInputFiles(portrait('ispack'))
  await expect(tiles).toHaveCount(10 + portraits.length)
  for (const { preset, folder } of portraits) {
    const section = book.getByRole('region', { name: folder, exact: true })
    await expect(btn(preset.name, section)).toBeVisible()
  }
  await page.mouse.move(0, 0)
  await expect.poll(digest).toBe(unedited)
  await screenshot('portrait-pack')
  const inspect = async (index, included, excluded = []) => {
    await btn(portraits[index].preset.name, book).click()
    await btn('查看预设效果', book).click()
    const list = dialog.getByRole('group', { name: '选择应用的效果' })
    for (const name of included) await expect(list.getByRole('checkbox', { name, exact: true })).toBeChecked()
    for (const name of excluded)
      await expect(list.getByRole('checkbox', { name, exact: true })).toHaveCount(0)
    return list
  }
  for (const [i, yes, no] of [
    [6, ['基础调色', '调色细节', '皮肤调整', '衣物'], ['五官', '身形', '液化保护']],
    [8, ['五官', '身形', '液化保护'], ['基础调色']],
    [10, ['衣物', '智能选区'], ['基础调色', '身形']],
  ]) {
    await inspect(i, yes, no)
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
  }
  // Inspect the whole recipe. Apply only the colour to stay independent of
  // optional local models, and prove the other sections do not leak through.
  const list = await inspect(0, [
    '基础调色',
    '调色细节',
    '皮肤调整',
    '五官',
    '身形',
    '衣物',
    '液化保护',
    '智能选区',
    '光影',
  ])
  await screenshot('portrait-contents')
  await btn('清空', dialog).click()
  await list.getByRole('checkbox', { name: '基础调色', exact: true }).check()
  await expect(dialog.locator('.lb-dependency')).toHaveCount(0)
  await btn('应用勾选效果', dialog).click()
  await expect(dialog).toHaveCount(0)
  await page.mouse.move(0, 0)
  await expect.poll(digest).not.toBe(unedited)
  await panel('调色')
  await expect(page.getByRole('slider', { name: '曝光', exact: true })).toHaveValue(
    String(portraitFirst.values.exposure),
  )
  await expect
    .poll(() =>
      page.evaluate(async () => {
        const library = await window.imageStride.load()
        const project = library.projects.find((row) => row.id === library.active)
        const photo = project.photos.find((row) => row.id === project.current)
        if (project.id !== 'demo' || photo.sample !== -1) throw Error('当前测试只允许内置样片')
        const edit = photo.edit
        const other = [
          'portrait',
          'repair',
          'complexion',
          'garment',
          'develop',
          'guard',
          'semantic',
          'lighting',
          'mixer',
          'curves',
        ]
        return {
          exposure: edit.values.exposure,
          untouched: other.every((key) => !edit[key]) && !edit.values.even && !edit.values.brighten,
        }
      }),
    )
    .toEqual({ exposure: portraitFirst.values.exposure, untouched: true })
  await page.keyboard.press('Control+z')
  await expect.poll(digest).toBe(unedited)
  await panel('预设')
  await picker.setInputFiles(portrait('islook'))
  await expect(tiles).toHaveCount(11 + portraits.length)
  await expect(btn(portraitFirst.name + ' (2)', book)).toBeVisible()
  await importCode('ImageStride-Portrait-IS1.txt')
  await expect(tiles).toHaveCount(total)
  await expect(btn(portraitFirst.name + ' (3)', book)).toBeVisible()
  await page.mouse.move(0, 0)
  await expect.poll(digest).toBe(unedited)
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
  await expect(book.locator('.look-grid button')).toHaveCount(total)
  for (const { preset } of [...entries, ...portraits]) await expect(btn(preset.name, book)).toBeVisible()
  console.log(
    '婚宴与人像两个练习包、单款、XMP、两份口令和三份生成工作流已导入，整套与分组应用、撤销和重开通过',
  )
})
