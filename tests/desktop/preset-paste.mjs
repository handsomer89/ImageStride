// Exercise keyboard routing without reading or replacing the system clipboard.
import assert from 'node:assert/strict'
import { expect as check, session, workspace } from './session.mjs'
import { mockPresetHub, starterHubEntries } from './offlineHub.mjs'
import { findPresets, presetRows } from './preset-steps.mjs'

const ctx = await workspace('preset-paste')
const expect = check.configure({ timeout: 8000 })
await session(ctx, async ({ app, page, btn, panel, numeric, canvas, digest }) => {
  await mockPresetHub(app)
  await page.context().setOffline(true)
  page.setDefaultTimeout(8000)
  const book = page.locator('.lb-book')
  const rows = presetRows(book)
  const film = page.locator('.fs-root')
  const mine = btn('全部', book.locator('.look-tab'))
  const dialog = page.getByRole('dialog', { name: '导入预设', exact: true })
  const effects = page.getByRole('dialog', { name: '粘贴修图效果', exact: true })
  const quick = btn('预设', page.locator('.tools'))

  // Dispatch the paste only if the shortcut was not consumed. Synthetic
  // ClipboardEvents do not insert text, so check cancellation in text fields.
  const shortcut = (key, text = '', phase = 'press') =>
    page.evaluate(
      ({ key, text, phase }) => {
        const target = document.activeElement
        const init = { bubbles: true, cancelable: true }
        const keys = { ...init, key, ctrlKey: true, code: 'Key' + key.toUpperCase() }
        const down = target.dispatchEvent(
          new KeyboardEvent('keydown', { ...keys, repeat: phase === 'repeat' }),
        )
        let paste
        if (down && key === 'v') {
          const clipboardData = new DataTransfer()
          clipboardData.setData('text/plain', text)
          paste = target.dispatchEvent(new ClipboardEvent('paste', { ...init, clipboardData }))
        }
        if (phase !== 'hold') target.dispatchEvent(new KeyboardEvent('keyup', keys))
        return { down, paste }
      },
      { key, text, phase },
    )
  const paste = (text, phase) => shortcut('v', text, phase)
  // Keep a real, distinct source ready. An accidental Ctrl+V fallback would
  // now open the effect-selection dialog instead of importing the recipe.
  await numeric('曝光', 0.38)
  const source = 'IMG_3023.JPG'
  await btn(source, film).click()
  await shortcut('c')
  await btn('IMG_3024.JPG', film).click()
  await expect.poll(() => canvas.evaluate((c) => c.width)).toBe(439)
  const original = await digest()
  await panel('预设')
  const single = starterHubEntries[0].preset.hubCode
  const name = starterHubEntries[0].preset.name
  const count = starterHubEntries.length
  const search = await findPresets(book)
  await search.focus()
  assert.deepEqual(await paste(single), { down: true, paste: true })
  await btn('关闭搜索', book).click()
  await btn('导入', book).click()
  const field = dialog.getByLabel('搜索共享库')
  await field.focus()
  assert.deepEqual(await paste(single), { down: true, paste: true })
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(rows).toHaveCount(count)
  await expect(effects).toHaveCount(0)

  // A code that is not valid must never reach the regular edit-paste handler.
  for (const damaged of ['IS1.old', 'IS2.P.not-valid.0', 'IS2.M.example.1']) {
    await quick.focus()
    await paste(damaged)
    await expect(book.getByRole('alert')).toBeVisible()
    await expect(rows).toHaveCount(count)
    await expect(effects).toHaveCount(0)
    assert.equal(await digest(), original)
  }
  await paste('  ' + single + '\r\n', 'hold')
  await expect(field).toHaveValue(single)
  await expect(dialog.getByLabel('共享口令')).toHaveValue(single)
  await paste(single, 'repeat')
  await expect(rows).toHaveCount(count)
  await expect(effects).toHaveCount(0)
  await btn('关闭共享库', dialog).click()
  await quick.focus()
  // Exercise an actual keyboard shortcut on a non-text control. Substitute
  // the fixture during capture without accessing the system clipboard data.
  await page.evaluate((text) => {
    window.addEventListener(
      'paste',
      (event) => {
        event.preventDefault()
        event.stopImmediatePropagation()
        const clipboardData = new DataTransfer()
        clipboardData.setData('text/plain', text)
        event.target.dispatchEvent(
          new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }),
        )
      },
      { capture: true, once: true },
    )
  }, single)
  await page.keyboard.press('Control+v')
  await expect(field).toHaveValue(single)
  await btn('下载到本地', dialog).click()
  await expect(dialog).toHaveCount(0)
  await expect(rows).toHaveCount(count + 1)
  await expect(btn(name + ' (2)', book)).toBeVisible()
  await expect(effects).toHaveCount(0)
  assert.equal(await digest(), original)

  // Ordinary text falls through to in-app effects. A hidden shelf should
  // never hijack Ctrl+V even when the clipboard happens to contain a code.
  for (const text of ['普通文字', single]) {
    if (text === single) await btn('关闭预设', book).click()
    else await mine.focus()
    await paste(text)
    await expect(effects).toContainText(source)
    await btn('关闭', effects).click()
    await expect(effects).toHaveCount(0)
  }
  await panel('预设')
  await mine.click()
  await expect(rows).toHaveCount(count + 1)
  assert.equal(await digest(), original)
  console.log('IS2 预览与手动确认、同名导入、过期口令拦截、按键重复、文字输入及原有修图粘贴通过')
})
