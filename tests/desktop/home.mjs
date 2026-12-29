// Disposable profile and generated fixtures only. The native file picker is
// replaced in this test process, so no personal album or folder is opened.
import assert from 'node:assert/strict'
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { PNG } from 'pngjs'
import { expect, session, workspace } from './session.mjs'

const ctx = await workspace('home')
const folder = join(ctx.work, 'folder')
const single = join(ctx.work, 'single.png')
const invalid = join(ctx.work, 'bad.png')
const fileProject = '片场 10'
const folderProject = '片场 2'
const emptyProject = '预留项目'
function fixture(channel) {
  const png = new PNG({ width: 192, height: 128 })
  for (let y = 0; y < png.height; y++) {
    for (let x = 0; x < png.width; x++) {
      const colors = [48 + x, 54 + y, 220 - Math.round(x / 2)]
      colors[channel] = 40 + Math.round(y / 2)
      png.data.set([...colors, 255], 4 * (y * png.width + x))
    }
  }
  return PNG.sync.write(png)
}
await mkdir(folder)
const original = fixture(0)
await writeFile(single, original)
await writeFile(invalid, Buffer.from('Not a PNG'))
await writeFile(join(folder, 'album-2.png'), fixture(1))
await writeFile(join(folder, 'album-10.png'), fixture(2))

await session(ctx, async ({ app, page, btn, numeric, screenshot }) => {
  const home = page.locator('.project-home')
  const openHome = async () => {
    await page.locator('.home-button').click()
    await expect(home).toBeVisible()
  }
  const action = (name) => btn(name, home).click()
  const key = (name) => page.keyboard.press(name)
  const create = page.getByRole('dialog', { name: '新建项目' })
  const nameField = create.getByRole('textbox', { name: '项目名称' })
  const location = btn('保存位置', create)
  async function checkProposal(name, directory) {
    await expect(nameField).toBeFocused()
    await expect(nameField).toHaveValue(name)
    await expect(location).toHaveText(directory)
  }
  const cards = home.locator('.project-grid article')
  const names = cards.locator('b')
  const search = home.getByPlaceholder('搜索项目')
  const checkGroups = async (...open) => {
    for (const name of ['白平衡', '光线', '颜色', '细节 · 降噪', '效果', '滤镜 · LUT'])
      await expect(btn(name, page.locator('.inspector'))).toHaveAttribute(
        'aria-expanded',
        String(open.includes(name)),
      )
  }
  const type = home.getByLabel('项目状态')
  const order = home.getByLabel('项目排序')
  const renameCurrent = async (name) => {
    const current = home.locator('article[data-current=true]')
    await current.getByTitle('重命名').click()
    const field = current.getByLabel('项目新名称')
    await field.fill(name)
    await field.press('Enter')
    await expect(current.locator('b')).toHaveText(name)
  }
  const pick = async (trigger, mode, files) => {
    await app.evaluate(({ dialog }, paths) => {
      const fake = async (_window, options) => {
        fake.calls.push(options.properties.includes('openDirectory') ? 'folder' : 'photos')
        return { canceled: !paths, filePaths: paths ?? [] }
      }
      fake.calls = []
      dialog.showOpenDialog = fake
    }, files)
    await trigger()
    await expect.poll(() => app.evaluate(({ dialog }) => dialog.showOpenDialog.calls)).toEqual([mode])
  }
  const fit = async () => {
    const overflow = await home.evaluate((el) =>
      Array.from(
        el.querySelectorAll('.home-actions,.shelf-heading,.home-filters,.project-grid,.home-shelf'),
      ).map((node) => node.scrollWidth - node.clientWidth),
    )
    assert.ok(
      overflow.every((value) => value <= 1),
      'Horizontal home overflow ' + overflow.join(', '),
    )
  }
  await openHome()
  const initial = await cards.count()
  await expect(cards.first()).toHaveAttribute('data-current', 'true')
  await expect(btn('照片导入', home)).toBeVisible()
  await expect(btn('文件夹导入', home)).toBeVisible()
  for (const item of [home.locator('.home-import'), home.locator('.home-search')]) {
    await expect(item).toBeVisible()
    await expect(item).not.toContainText(/Ctrl|Shift|Enter/i)
  }
  await pick(() => action('照片导入'), 'photos', null)
  await pick(() => key('Control+Shift+o'), 'folder', null)
  await expect(home).toBeVisible()
  await expect(cards).toHaveCount(initial)
  await expect(page.locator('.notice')).toBeHidden()
  await pick(() => action('照片导入'), 'photos', [invalid])
  await expect(page.locator('.notice')).toBeVisible()
  await expect(home).toBeVisible()
  await expect(cards).toHaveCount(initial)

  await pick(() => key('Control+o'), 'photos', [single])
  await checkProposal('single', ctx.work)
  await btn('取消', create).click()
  await expect(create).toBeHidden()
  await expect(cards).toHaveCount(initial)
  assert.equal((await readdir(ctx.work)).some(name => name.endsWith('.isproject')), false)

  await pick(() => key('Control+o'), 'photos', [invalid, single])
  await checkProposal('single', ctx.work)
  await screenshot('new-project')
  await btn('创建项目', create).click()
  await expect(home).toBeHidden()
  await expect(page.locator('.fs-photo')).toHaveCount(1)
  await expect(btn('single.png')).toBeVisible()
  await expect(page.locator('.fs-strip')).toBeVisible()
  await checkGroups()
  await numeric('曝光', 0.25)
  await btn('滤镜 · LUT').click()
  await checkGroups('光线', '滤镜 · LUT')
  await openHome()
  await expect(cards).toHaveCount(initial + 1)
  await renameCurrent(fileProject)

  await pick(() => action('文件夹导入'), 'folder', [folder])
  await checkProposal('folder', folder)
  await btn('创建项目', create).click()
  await expect(home).toBeHidden()
  await expect(page.locator('.fs-photo')).toHaveCount(2)
  await expect(btn('album-2.png')).toBeVisible()
  await expect(btn('album-10.png')).toBeVisible()
  await checkGroups()
  await btn('白平衡').click()
  await btn('album-10.png').click()
  await expect(page.locator('.isv-meta')).toContainText('album-10.png')
  await checkGroups('白平衡')
  await openHome()
  await expect(cards).toHaveCount(initial + 2)
  await renameCurrent(folderProject)

  // A manual empty project uses the same dialog, including from the trash.
  await action('回收站')
  await key('Control+n')
  await expect(nameField).toBeFocused()
  await nameField.fill(emptyProject)
  await pick(() => location.click(), 'folder', [ctx.work])
  await expect(location).toHaveText(ctx.work)
  await btn('创建项目', create).click()
  await expect(home).toBeHidden()
  await openHome()
  await expect(cards).toHaveCount(initial + 3)
  await expect(names.first()).toHaveText(emptyProject)
  await expect(cards.first().getByTitle('当前项目正在使用')).toBeDisabled()
  await fit()
  await screenshot('projects')
  assert.ok((await readdir(ctx.work)).includes(emptyProject + '.isproject'))
  await cards.first().getByTitle('项目文件操作').click()
  await expect(btn('备份项目', home)).toBeVisible()
  await screenshot('project-actions')
  await key('Escape')
  await expect(home).toBeVisible()
  await expect(btn('备份项目', home)).toBeHidden()

  await action('最近打开')
  await expect(names.nth(0)).toHaveText(emptyProject)
  await expect(names.nth(1)).toHaveText(folderProject)
  await expect(names.nth(2)).toHaveText(fileProject)
  await action('本地项目')
  await key('Control+f')
  await expect(search).toBeFocused()
  await search.fill('片场')
  await order.selectOption('ascending')
  await expect(names).toHaveText([folderProject, fileProject])
  await order.selectOption('descending')
  await expect(names).toHaveText([fileProject, folderProject])
  await order.selectOption('most')
  await expect(names).toHaveText([folderProject, fileProject])
  await order.selectOption('least')
  await expect(names).toHaveText([fileProject, folderProject])
  await type.selectOption('original')
  await expect(names).toHaveText([folderProject])
  await type.selectOption('edited')
  await expect(names).toHaveText([fileProject])
  await search.clear()
  await type.selectOption('empty')
  await expect(names).toHaveText([emptyProject])
  await type.selectOption('all')
  await page.setViewportSize({ width: 1024, height: 668 })
  await fit()
  await screenshot('compact-projects')
  await cards.filter({ hasText: folderProject }).getByTitle('移至回收站').click()
  await expect(cards).toHaveCount(initial + 2)
  await action('最近打开')
  await expect(home.getByText(folderProject, { exact: true })).toHaveCount(0)
  await action('回收站')
  await expect(names).toHaveText([folderProject])
  await action('恢复')
  await expect(home.getByText('回收站为空')).toBeVisible()
  await action('本地项目')
  await expect(cards).toHaveCount(initial + 3)
  await search.fill('找不到此项目')
  await expect(home.getByText('没有匹配的项目')).toBeVisible()
  await key('Escape')
  await expect(search).toHaveValue('')
  await search.fill('１０ 片场')
  await expect(names).toHaveText([fileProject])
  await expect(home.locator('.home-search')).not.toContainText(/Ctrl|Enter/i)
  await key('Enter')
  await expect(home).toBeHidden()
  await page.setViewportSize({ width: 1440, height: 900 })
  await expect(btn('single.png')).toBeVisible()
  await checkGroups('光线', '滤镜 · LUT')
  await expect(page.getByRole('slider', { name: '曝光', exact: true })).toHaveValue('0.25')
  await expect(page.getByText('已保存到本机', { exact: true })).toBeVisible()
})

await session(ctx, async ({ page, btn }) => {
  const home = page.locator('.project-home')
  await page.locator('.home-button').click()
  await btn('最近打开', home).click()
  const names = home.locator('.project-grid article b')
  await expect(names.first()).toHaveText(fileProject)
  await expect(names.nth(1)).toHaveText(emptyProject)
  await expect(names.nth(2)).toHaveText(folderProject)
  await btn('返回修图', home).click()
  await expect(btn('single.png')).toBeVisible()
  await expect(btn('光线')).toHaveAttribute('aria-expanded', 'true')
  await expect(btn('滤镜 · LUT')).toHaveAttribute('aria-expanded', 'true')
  await expect(btn('白平衡')).toHaveAttribute('aria-expanded', 'false')
  assert.deepEqual(await readFile(single), original)
  console.log('首页导入、取消与坏图保护、空项目、排序、筛选、回收站、最近项目和分组跨项目记忆通过')
})
