import assert from 'node:assert/strict'
import { expect } from './session.mjs'

export const presetRows = (scope) => scope.locator('.lb-rows .lb-name')

export async function findPresets(book) {
  const search = book.getByLabel('搜索预设', { exact: true })
  if (!(await search.isVisible())) await book.getByRole('button', { name: '查找预设', exact: true }).click()
  await expect(search).toBeVisible()
  return search
}

// The row name commits. The details action is the non-destructive way to
// select a recipe for sharing, editing its strength or preparing a batch.
export async function inspectPreset(page, name, close = false) {
  const book = page.locator('.lb-book')
  const dialog = page.getByRole('dialog', { name: '预设效果', exact: true })
  await book.getByRole('button', { name: '查看「' + name + '」明细', exact: true }).click()
  await expect(dialog).toBeVisible()
  if (close) {
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
  }
}

// Observe the old delayed preview window, not just the first and last frames.
// A preview that reverts on pointer leave must fail this check as well.
export async function hoverUnchanged(row, read) {
  const page = row.page()
  const before = await read()
  await row.hover()
  const start = Date.now()
  do {
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => done())))
    assert.deepEqual(await read(), before, '悬停不得临时改变照片')
  } while (Date.now() - start < 400)
  await page.mouse.move(0, 0)
  assert.deepEqual(await read(), before)
}
