// Exercise the actual offline gate before any catalog exists. Do not prime
// models, pass a consent flag, or reuse a regular application user profile.
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, realpath, rmdir, writeFile } from 'node:fs/promises'
import { join, relative, resolve } from 'node:path'
import { _electron } from '@playwright/test'
import { PNG } from 'pngjs'
import { termsAt } from '../../desktop/agreement.cjs'
import { acceptAgreement, openTestProject, agreementURL } from './accept-agreement.mjs'
import { root, expect } from './session.mjs'

const local = join(root, '.local')
await mkdir(local, { recursive: true })
assert.equal(relative(await realpath(root), await realpath(local)), '.local')
const work = await mkdtemp(join(local, 'agreement-'))
const profile = join(work, 'profile')
await mkdir(profile)
const terms = termsAt(root)
const executablePath = process.argv[2] && process.argv[2] !== '-' ? resolve(process.argv[2]) : undefined
const record = join(profile, 'agreement.json')
const database = join(profile, 'library.sqlite3')
const queue = join(work, 'queued.png')
const image = new PNG({ width: 96, height: 72 })
image.data.fill(255)
await writeFile(queue, PNG.sync.write(image))
console.log('agreement', work)

function untouched() {
  for (const name of [
    'library.sqlite3',
    'models',
    'generated',
    'generation.json',
    'model-selection-seen.txt',
    'window.json',
  ])
    assert.ok(!existsSync(join(profile, name)), '同意前不应写入 ' + name)
}

async function inspect(page) {
  assert.deepEqual(
    await page.evaluate(() => [typeof window.imageStride, Object.keys(window.imageStrideAgreement)]),
    ['undefined', ['decide']],
  )
  const consent = page.getByRole('checkbox', { name: /我已阅读并同意/ })
  const accept = page.getByRole('button', { name: '同意并继续' })
  await expect(consent).not.toBeChecked()
  await expect(accept).toBeDisabled()
  await expect(accept).toBeInViewport({ ratio: 1 })
  await expect(accept).toHaveCSS('background-color', 'rgb(152, 213, 83)')
  const panel = page.getByRole('tabpanel')
  assert.equal(await panel.textContent(), terms.agreement)
  const reader = () =>
    panel.evaluate((node) => ({
      scroll: node.scrollHeight > node.clientHeight,
      fits: node.scrollWidth === node.clientWidth,
      font: parseFloat(getComputedStyle(node).fontSize),
    }))
  assert.deepEqual(await reader(), { scroll: true, fits: true, font: 16 })
  await page.screenshot({ path: join(work, 'first-use.png'), scale: 'css' })
  await panel.press('End')
  await expect.poll(() => panel.evaluate((node) => node.scrollTop)).toBeGreaterThan(0)
  const license = page.getByRole('tab', { name: '软件许可证 · CC BY-NC-SA 4.0', exact: true })
  await license.click()
  assert.equal(await panel.textContent(), terms.license)
  await page.getByRole('button', { name: '放大字号' }).click()
  assert.deepEqual(await reader(), { scroll: true, fits: true, font: 18 })
  await page.screenshot({ path: join(work, 'license.png'), scale: 'css' })
  await license.press('ArrowLeft')
  assert.equal(await panel.textContent(), terms.agreement)
  await consent.check()
  await expect(accept).toBeEnabled()
  await consent.uncheck()
  await expect(accept).toBeDisabled()
  untouched()
}

async function run(stage) {
  const initial = stage === 'decline' || stage === 'accept'
  const update = stage.startsWith('update')
  const args = [...(executablePath ? [] : ['.']), '--user-data-dir=' + profile, ...(initial ? [queue] : [])]
  const app = await _electron.launch({ executablePath, args, cwd: root, timeout: 45000 })
  const child = app.process()
  const exit = new Promise((done) => child.once('exit', done))
  async function exited() {
    let timer
    try {
      const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => reject(Error('退出超时')), 15000)
      })
      assert.equal(await Promise.race([exit, timeout]), 0)
    } finally {
      clearTimeout(timer)
    }
  }
  const errors = [],
    requests = []
  let page
  try {
    const info = await app.evaluate(({ app, BrowserWindow, dialog }) => {
      dialog.showErrorBox = () => app.exit(77)
      const win = BrowserWindow.getAllWindows()[0]
      if (win) {
        win.webContents.setBackgroundThrottling(false)
        // A hidden native window can have no DWM surface. Let the real
        // application show it so screenshots and keyboard focus are testable.
      }
      return { profile: app.getPath('userData'), packaged: app.isPackaged }
    })
    assert.equal(relative(await realpath(profile), await realpath(info.profile)), '')
    assert.equal(info.packaged, !!executablePath)
    page = await app.firstWindow()
    page.setDefaultTimeout(25000)
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('request', (req) => {
      if (/^(https?|wss?):/i.test(req.url())) requests.push(req.url())
    })
    await page.setViewportSize({ width: 1024, height: 668 })
    if (stage !== 'reopen') {
      await page.waitForURL(agreementURL)
      await expect(page.locator('#agreement')).toBeVisible()
      if (initial) untouched()
      if (update) await expect(page.getByRole('heading', { name: '条款已更新' })).toBeVisible()
      if (stage === 'decline' || stage === 'update-decline') {
        if (initial) await inspect(page)
        try {
          if (initial) await page.getByRole('button', { name: '不同意并退出' }).click()
          else await page.keyboard.press('Escape')
        } catch (error) {
          // The window can close on keydown, before Playwright sends keyup.
          if (!/Target page, context or browser has been closed/.test(error.message)) throw error
        }
        await exited()
        return
      }
      if (stage === 'accept') {
        // An unwritable destination must not release the gate. The directory
        // exists only inside this newly created profile, and stays empty.
        await mkdir(record)
        await page.getByRole('checkbox', { name: /我已阅读并同意/ }).check()
        await page.getByRole('button', { name: '同意并继续' }).click()
        await expect(page.getByRole('alert')).toContainText('无法保存同意记录')
        untouched()
        await rmdir(record)
      }
      assert.equal(await acceptAgreement(page, app), true)
    } else {
      await page.waitForURL('stride://editor/index.html')
      assert.equal(await acceptAgreement(page, app), false)
    }
    if (stage === 'accept') {
      const create = page.getByRole('dialog', { name: '新建项目' })
      await expect(create.getByLabel('项目名称')).toHaveValue('queued')
      await create.getByRole('button', { name: '创建项目' }).click()
    } else await openTestProject(page)
    await expect(page.locator('.isv-meta')).toContainText('queued.png')
    // Compact layouts hide the status label while retaining its live text.
    await expect(page.getByText('已保存到本机', { exact: true })).toBeAttached()
    assert.equal(await page.evaluate(() => typeof window.imageStrideAgreement), 'undefined')
    await app.close()
    await exited()
  } catch (error) {
    if (page && !page.isClosed())
      await page.screenshot({ path: join(work, stage + '-failure.png'), scale: 'css' }).catch(() => {})
    await app.evaluate(({ app }) => app.exit(1)).catch(() => {})
    throw error
  } finally {
    assert.deepEqual(errors, [])
    assert.deepEqual(requests, [])
  }
}

await run('decline')
untouched()
assert.ok(!existsSync(record))
await run('accept')
const first = await readFile(record, 'utf8')
const accepted = JSON.parse(first)
assert.equal(accepted.agreementHash, terms.agreementHash)
assert.equal(accepted.licenseHash, terms.licenseHash)
assert.equal(accepted.accepted, true)
await run('reopen')
assert.equal(await readFile(record, 'utf8'), first)
const snapshot = await readFile(database)
const previous = JSON.stringify({ ...accepted, licenseHash: '0'.repeat(64) })
await writeFile(record, previous)
await run('update-decline')
assert.deepEqual(await readFile(database), snapshot)
assert.equal(await readFile(record, 'utf8'), previous)
await run('update-accept')
assert.equal(JSON.parse(await readFile(record, 'utf8')).licenseHash, terms.licenseHash)
console.log('真实协议、离线拒绝、写入失败、延迟导入、重开、条款更新及旧项目保护通过')
