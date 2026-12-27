// Exercise the files built for this release in an isolated, offline profile.
// The public practice photo and attached previews need no model weights.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { readFile } from 'node:fs/promises'
import { expect, root, session, workspace } from './session.mjs'
import { mockPresetHub } from './offlineHub.mjs'
import { inspectPreset, presetRows } from './preset-steps.mjs'

const { version } = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
const dir = join(root, 'release', version, 'samples')
const file = (name) => join(dir, 'ImageStride-' + name)
const text = (name) => readFile(file(name), 'utf8')
async function pack(name) {
  const content = await text(name)
  const example = await readFile(join(root, 'docs/examples', 'ImageStride-' + name), 'utf8')
  assert.ok(content === example, '本地练习文件与公开示例不同 ' + name)
  return JSON.parse(content).entries
}
const tones = await pack('Tone.ispack')
const portraits = await pack('Portrait.ispack')
const entries = [...tones, ...portraits]
assert.equal(tones.length, 4)
assert.equal(portraits.length, 3)
assert.equal(new Set(entries.map(({ preset }) => preset.name)).size, 7)
const codes = [
  ['合照自然精修', (await text('Group-IS2.txt')).trim()],
  ['轻修留纹', (await text('Skin-IS2.txt')).trim()],
]
const ctx = await workspace('samples')
const initial = 7
const withShared = initial + codes.length
const total = withShared + entries.length + 3 // Two packs, two ISLOOK files and one XMP.

await session(ctx, async ({ app, page, btn, panel, openDevelop, digest, screenshot, work }) => {
  await mockPresetHub(app)
  const unedited = await digest()
  await panel('预设')
  const book = page.locator('.lb-book')
  const toolbar = book.locator('.preset-files')
  const rows = presetRows(book)
  const hub = page.locator('.hub-dialog[data-kind="preset"]')
  const dialog = page.locator('.lb-dialog')
  async function importLocal(...names) {
    await btn('导入', toolbar).click()
    await expect(hub).toBeVisible()
    await expect(btn('从文件导入', hub)).toBeEnabled()
    await hub.getByLabel('选择 XMP 或 ISLOOK 预设').setInputFiles(names.map(file))
    await expect(hub).toHaveCount(0)
  }
  async function exportMenu(action) {
    await btn('导出', toolbar).click()
    await btn(action, toolbar.locator('.lb-popover')).click()
  }

  await expect(rows).toHaveCount(initial)
  // The shared address refers to the original, not the renamed local copy.
  for (const [index, [name, code]] of codes.entries()) {
    await inspectPreset(page, name, true)
    await exportMenu('复制共享口令')
    await expect(dialog.getByLabel('共享口令', { exact: true })).toHaveValue(code)
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    await btn('导入', toolbar).click()
    await hub.getByLabel('搜索共享库').fill(code)
    await expect(hub.locator('.hub-list button')).toHaveCount(1)
    await expect(hub.locator('.hub-title strong')).toHaveText(name)
    await expect(hub.getByLabel('共享口令', { exact: true })).toHaveValue(code)
    await expect(hub.locator('.lb-preview-pair img')).toHaveCount(2)
    await expect(rows).toHaveCount(initial + index)
    await btn('下载到本地', hub).click()
    await expect(hub).toHaveCount(0)
    await expect(rows).toHaveCount(initial + index + 1)
    assert.equal(await digest(), unedited)
  }

  await importLocal('Tone.ispack')
  await expect(rows).toHaveCount(withShared + tones.length)
  const tone = tones[0].preset
  await btn(tone.name, book).hover()
  await expect(page.locator('.lb-preview-hint img')).toHaveCount(2)
  await page.mouse.move(0, 0)
  assert.equal(await digest(), unedited)
  await screenshot('imported')
  await btn(tone.name, book).click()
  await expect(btn(tone.name, book)).toHaveAttribute('aria-pressed', 'true')
  await expect.poll(digest).not.toBe(unedited)
  await panel('调色')
  await openDevelop('光线')
  const exposure = page.getByRole('slider', { name: '曝光', exact: true })
  await expect(exposure).toHaveValue(String(tone.values.exposure))
  await page.keyboard.press('Control+z')
  await expect.poll(digest).toBe(unedited)

  await panel('预设')
  await importLocal('Portrait.ispack')
  await expect(rows).toHaveCount(withShared + entries.length)
  for (const { preset, folder } of entries) {
    const section = book.getByRole('region', { name: folder, exact: true })
    await expect(btn(preset.name, section)).toBeVisible()
  }
  await page.mouse.move(0, 0)
  await expect.poll(digest).toBe(unedited)
  await screenshot('portrait-pack')

  // Round-trip the imported image pair without taking pixels from the editor.
  const portrait = portraits[0].preset
  await inspectPreset(page, portrait.name, true)
  await exportMenu('导出预设')
  await expect(btn('保留预览', dialog)).toHaveAttribute('aria-pressed', 'true')
  await expect(dialog.locator('.lb-preview-pair img')).toHaveCount(2)
  const target = join(work, 'exported.islook')
  await app.evaluate(({ session }, path) => {
    session.defaultSession.once('will-download', (_event, item) => item.setSavePath(path))
  }, target)
  await btn('保存 ISLOOK', dialog).click()
  await expect(dialog).toHaveCount(0)
  await expect.poll(async () => {
    try {
      return JSON.parse(await readFile(target, 'utf8')).preset.name
    } catch {
      return ''
    }
  }).toBe(portrait.name)
  assert.deepEqual(JSON.parse(await readFile(target, 'utf8')).preset, portrait)

  // Use only the basic colour section so the test never needs face or mask models.
  await inspectPreset(page, portrait.name)
  const list = dialog.getByRole('group', { name: '选择应用的效果' })
  const checkbox = (name) => list.getByRole('checkbox', { name, exact: true })
  for (const name of ['基础调色', '调色细节', '皮肤调整', '衣物', '智能选区', '光影'])
    await expect(checkbox(name)).toBeChecked()
  for (const name of ['五官', '身形', '液化保护']) await expect(checkbox(name)).toHaveCount(0)
  await screenshot('portrait-contents')
  await btn('清空', dialog).click()
  await checkbox('基础调色').check()
  await expect(dialog.locator('.lb-dependency')).toHaveCount(0)
  await btn('应用勾选效果', dialog).click()
  await expect(dialog).toHaveCount(0)
  await expect.poll(digest).not.toBe(unedited)
  await panel('调色')
  await openDevelop('光线')
  await expect(exposure).toHaveValue(String(portrait.values.exposure))
  await expect
    .poll(() =>
      page.evaluate(async () => {
        const library = await window.imageStride.load()
        const project = library.projects.find((row) => row.id === library.active)
        const photo = project.photos.find((row) => row.id === project.current)
        if (project.id !== 'demo' || photo.sample !== -1) throw Error('当前测试只允许内置样片')
        const edit = photo.edit
        const other = [
          'portrait', 'repair', 'complexion', 'garment', 'develop',
          'guard', 'semantic', 'lighting', 'mixer', 'curves',
        ]
        return {
          exposure: edit.values.exposure,
          untouched: other.every((key) => !edit[key]) && !edit.values.even && !edit.values.brighten,
        }
      }),
    )
    .toEqual({ exposure: portrait.values.exposure, untouched: true })
  await page.keyboard.press('Control+z')
  await expect.poll(digest).toBe(unedited)

  await panel('预设')
  await importLocal('Portrait.islook', 'Tone.islook', 'Tone.xmp')
  await expect(rows).toHaveCount(total)
  for (const name of [portrait.name + ' (2)', tone.name + ' (2)', tone.name + ' (3)'])
    await expect(btn(name, book)).toBeVisible()
  await btn('关闭预设', book).click()
  await btn('AI 生成', page.locator('.tools')).click()
  const gw = page.getByRole('dialog', { name: '生成工作流', exact: true })
  const picker = btn('选择工作流', gw)
  const gallery = gw.locator('.gw-gallery')
  const flows = page.locator('.hub-dialog[data-kind="workflow"]')
  await picker.click()
  await expect(gallery.locator('.gw-gallery-item')).toHaveCount(6)
  await page.keyboard.press('Escape')
  await expect(gallery).toHaveCount(0)
  for (const name of ['Light', 'Studio', 'Flower']) {
    const filename = name + '.isflow'
    const { workflow } = JSON.parse(await text(filename))
    await btn('导入', gw.locator('.gw-shelf')).click()
    await expect(btn('从文件导入', flows)).toBeEnabled()
    await flows.getByLabel('工作流文件').setInputFiles(file(filename))
    await expect(flows).toHaveCount(0)
    await expect(picker).toHaveText(workflow.name + ' (2)')
    await expect(gw.getByLabel('生成指令')).toHaveValue(workflow.prompt)
    await expect(gw.getByLabel('生成分辨率')).toHaveValue(String(workflow.resolution))
    await expect(gw.locator('.gw-job')).toHaveCount(0)
  }
  await picker.click()
  await expect(gallery.locator('.gw-gallery-item')).toHaveCount(9)
  await page.keyboard.press('Escape')
  await expect(gallery).toHaveCount(0)
  await btn('关闭工作流', gw).click()
  assert.equal(await digest(), unedited)
  await expect(page.getByText('已保存到本机', { exact: true })).toBeVisible()
})

await session(ctx, async ({ page, panel, btn }) => {
  await panel('预设')
  const book = page.locator('.lb-book')
  await expect(presetRows(book)).toHaveCount(total)
  for (const { preset } of entries) await expect(btn(preset.name, book)).toBeVisible()
  console.log('两套基础练习包、单款、XMP、两条 IS2 口令与三份工作流已核对，分组应用、导出、撤销和重开通过')
})
