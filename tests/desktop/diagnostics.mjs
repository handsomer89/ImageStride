// Exercise the real bridge and ZIP writer in an isolated profile. Keep browser,
// file manager and save dialogs inside the fixture, even for a packaged run.
import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { dirname, join, relative } from 'node:path'
import { makeDng } from '../fixtures/dng.mjs'
import { unzipSync } from 'fflate'
import { expect, offlineHub, openSettings, session, workspace } from './session.mjs'

const ctx = await workspace('diagnostics')
const archive = join(ctx.work, '另存为.zip')
const issues = 'https://github.com/handsomer89/ImageStride/issues'

async function intercept(app) {
  await offlineHub(app)
  await app.evaluate(({ app, session, shell, dialog }, filePath) => {
    session.defaultSession.enableNetworkEmulation({ offline: true })
    const probe = {
      downloads: app.getPath('downloads'),
      opened: [],
      revealed: [],
      saves: [],
    }
    globalThis.diagnosticProbe = probe
    dialog.showSaveDialog = async (...args) => {
      probe.saves.push(args.at(-1).defaultPath)
      return probe.saves.length === 1 ? { canceled: true, filePath: '' } : { canceled: false, filePath }
    }
    shell.openExternal = async (url) => { probe.opened.push(url) }
    shell.showItemInFolder = (file) => { probe.revealed.push(file) }
    shell.openPath = async (file) => {
      probe.opened.push(file)
      return ''
    }
  }, archive)
}

function entries(text) {
  const rows = text.trim().split(/\r?\n/)
  assert.ok(rows.every((line) => typeof JSON.parse(line) === 'object'))
  assert.ok(rows.some((line) => line.includes('"app.start"')))
  assert.ok(!text.includes(ctx.work))
  return rows
}

await session(ctx, async ({ app, page, btn }) => {
  await intercept(app)
  const probe = () => app.evaluate(() => globalThis.diagnosticProbe)
  const originalURL = page.url()
  // Inject Electron lifecycle notifications, not a destructive real crash.
  await app.evaluate(({ app }) => {
    const details = { reason: 'crashed', exitCode: 7, name: 'private-canary' }
    app.emit('child-process-gone', {}, { ...details, type: 'GPU' })
    app.emit('render-process-gone', {}, {}, details)
    app.emit('child-process-gone', {}, { ...details, type: 'Utility', reason: 'clean-exit' })
    process.emit('uncaughtExceptionMonitor', Error('private-canary'))
  })
  await page.evaluate(() => {
    window.dispatchEvent(new ErrorEvent('error', { message: 'private-canary' }))
    window.dispatchEvent(new Event('unhandledrejection'))
    window.imageStride.diagnosticEvent('import.failed', { failed: 1, model: 'private-canary', path: 'private-canary' })
    window.imageStride.diagnosticEvent('generation.crash', { code: 'Error' })
  })
  await page.setViewportSize({ width: 1024, height: 668 })
  const box = await openSettings(page)
  const entry = btn('故障诊断', box)
  await expect(entry).toHaveCount(0)
  await btn('高级设置', box).click()
  await expect(entry).toBeInViewport({ ratio: 0.98 })
  await btn('GPU 加速', box).focus()
  await page.keyboard.press('Tab')
  await expect(entry).toBeFocused()
  await page.keyboard.press('Enter')
  const pane = box.getByRole('region', { name: '故障诊断', exact: true })
  const back = btn('返回高级设置', pane)
  const verbose = pane.getByRole('checkbox', { name: '详细日志（15 分钟）' })
  const preview = pane.getByRole('region', { name: '日志预览' })
  await expect(back).toBeFocused()
  await expect(pane).toContainText('不会自动上传')
  await expect(preview).toHaveCount(0)
  await expect(verbose).toBeEnabled()
  await expect(verbose).not.toBeChecked()
  if (process.env.IMAGESTRIDE_TEST_SCREENSHOTS)
    await box.screenshot({ path: join(ctx.work, 'diagnostics-zh.png') })
  await page.keyboard.press('Tab')
  await expect(verbose).toBeFocused()
  await page.keyboard.press('Space')
  await expect(verbose).toBeChecked()
  await expect(pane).toContainText(/将在 .+ 或重启后关闭/)
  await page.keyboard.press('Escape')
  await expect(entry).toBeFocused()
  await entry.click()
  await expect(verbose).toBeChecked()
  await verbose.click()
  await expect(verbose).not.toBeChecked()
  await btn('查看最近日志', pane).click()
  await expect(preview).toContainText('app.start')
  await expect(preview.locator('pre').first()).not.toBeEmpty()
  assert.ok(entries(await preview.locator('pre').last().innerText()).length <= 100)

  const save = btn('导出诊断包（ZIP）', pane)
  await save.click()
  await expect(pane.getByRole('status')).toHaveText('已取消导出诊断包。')
  assert.deepEqual((await probe()).revealed, [])
  await save.click()
  await expect(pane.getByRole('status')).toHaveText('诊断包已保存。')
  await expect.poll(async () => (await probe()).revealed).toEqual([archive])
  const { saves, downloads, opened } = await probe()
  assert.equal(saves.length, 2)
  for (const file of saves) {
    assert.equal(relative(downloads, dirname(file)), '')
    assert.match(file, /\.zip$/i)
  }
  assert.deepEqual(opened, [])
  const bytes = await readFile(archive)
  const files = unzipSync(bytes)
  assert.deepEqual(Object.keys(files).sort(), ['README.txt', 'events.jsonl', 'system.txt'])
  const decode = (name) => new TextDecoder('utf8', { fatal: true }).decode(files[name])
  const reported = entries(decode('events.jsonl')).map(line => JSON.parse(line).event)
  for (const event of ['gpu.crash', 'renderer.crash', 'main.crash', 'renderer.error', 'renderer.rejection', 'import.failed'])
    assert.ok(reported.includes(event), event)
  assert.ok(!reported.includes('utility.crash') && !reported.includes('generation.crash'))
  assert.ok(!decode('events.jsonl').includes('private-canary'))
  assert.ok(decode('system.txt').trim())
  assert.ok(decode('README.txt').trim())

  const clear = btn('清除本地日志', pane)
  await clear.click()
  await expect(btn('取消', pane)).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(clear).toBeFocused()
  await expect(btn('确认清除', pane)).toHaveCount(0)
  await btn('刷新日志', pane).click()
  await expect(clear).toBeEnabled()
  await expect(preview).toContainText('app.start')
  await clear.click()
  await btn('确认清除', pane).click()
  await expect(pane.getByRole('status')).toHaveText('已清除本地日志。')
  await expect(preview).toHaveCount(0)
  await btn('查看最近日志', pane).click()
  await expect(preview).toBeVisible()
  await expect(preview).not.toContainText('app.start')
  assert.ok(bytes.equals(await readFile(archive)))

  await back.click()
  await expect(entry).toBeFocused()
  await btn('外观', box).click()
  await box.getByLabel('界面语言').selectOption('en-US')
  const settings = page.getByRole('dialog', { name: 'Settings', exact: true })
  await btn('Advanced settings', settings).click()
  await btn('Diagnostics', settings).click()
  const english = settings.getByRole('region', { name: 'Diagnostics', exact: true })
  await expect(english).toContainText('No automatic uploads.')
  await expect(btn('Export diagnostics (ZIP)', english)).toBeVisible()
  await expect(btn('Clear local logs', english)).toBeVisible()
  await btn('View recent logs', english).click()
  await expect(english.getByRole('heading', { name: 'Device summary' })).toBeVisible()
  await expect(english.getByRole('heading', { name: 'Recent events' })).toBeVisible()
  assert.ok(await english.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await btn('Open GitHub Issues', english).click()
  await expect.poll(async () => (await probe()).opened).toEqual([issues])
  assert.equal(page.url(), originalURL)
  await expect(english.getByRole('alert')).toHaveCount(0)
  await english.getByRole('checkbox', { name: 'Verbose logging (15 minutes)' }).click()
  await expect(english).toContainText(/Turns off at .+ or on restart/)
  await btn('Back to Advanced settings', english).click()
  await expect(btn('Diagnostics', settings)).toBeFocused()
  await btn('Close', settings).click()
})

await session(ctx, async ({ app, page, btn, choose }) => {
  await intercept(app)
  // Plug in a constrained budget at the same boundary used on a real device.
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('studio:previewMemory')
    ipcMain.handle('studio:previewMemory', () => ({ ramGiB: 16, availableGiB: 1 }))
  })
  const source = join(ctx.work, 'private-canary.dng')
  await writeFile(source, makeDng(6))
  await choose([source])
  await page.keyboard.press('Control+o')
  await expect(page.locator('.isv-precision')).toHaveAttribute('title', /memory/i)
  const data = await page.evaluate(() => window.imageStride.diagnostics('view'))
  assert.ok(data.events.map(line => JSON.parse(line)).some(row =>
    row.event === 'precision.limited' && row.reason === 'memory' && row.format === 'raw'))
  assert.ok(!data.events.join('').includes('private-canary'))
  await btn('Settings', page.locator('.head-right')).click()
  const settings = page.getByRole('dialog', { name: 'Settings', exact: true })
  await btn('Advanced settings', settings).click()
  await btn('Diagnostics', settings).click()
  const logging = settings.getByRole('checkbox', { name: 'Verbose logging (15 minutes)' })
  await expect(logging).toBeEnabled()
  await expect(logging).not.toBeChecked()
  console.log('诊断入口、键盘、中英文、日志预览、ZIP 另存、清除确认、Issues 拦截和重启关闭详细日志通过')
})
